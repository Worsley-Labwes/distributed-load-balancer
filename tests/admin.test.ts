import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminApp } from "../src/admin/adminApi.js";
import { SwitchableAlgorithm } from "../src/balancer/algorithms/switchable.js";
import type { Backend } from "../src/balancer/types.js";
import { createApp } from "../src/backends/app.js";
import { HealthMonitor } from "../src/health/healthMonitor.js";
import { createProxyServer } from "../src/proxy/proxy.js";
import { BackendRegistry } from "../src/registry/backendRegistry.js";
import { CircuitBreakers } from "../src/resilience/circuitBreaker.js";

const servers: Server[] = [];
const pool: Backend[] = [];
const apiKey = "test-key-at-least-16";
const auth = { Authorization: `Bearer ${apiKey}` };

beforeAll(async () => {
  for (const id of ["a", "b"]) {
    const server = createApp(id).listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    pool.push({ id, url: new URL(`http://127.0.0.1:${port}`) });
  }
});

afterAll(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

function setup() {
  const registry = new BackendRegistry([pool[0]], {
    hosts: ["127.0.0.1"],
    minPort: 1,
    maxPort: 65535,
  });
  const health = new HealthMonitor(registry.all, {
    intervalMs: 100,
    timeoutMs: 500,
    failureThreshold: 2,
    recoveryThreshold: 1,
  });
  const breakers = new CircuitBreakers({
    failureThreshold: 5,
    openMs: 1000,
    halfOpenMaxRequests: 1,
    successThreshold: 1,
  });
  const algorithm = new SwitchableAlgorithm("round-robin");
  const admin = createAdminApp({ apiKey, registry, health, breakers, algorithm });
  const proxy = createProxyServer({
    backends: registry.routable,
    algorithm,
    health,
    breakers,
    connectTimeoutMs: 500,
    responseTimeoutMs: 2000,
  });
  const who = async () => (await request(proxy).get("/api/server-info")).body.serverId;
  return { registry, health, admin, proxy, who };
}

describe("admin API", () => {
  it("requires the key", async () => {
    const { admin } = setup();
    await request(admin).get("/admin/servers").expect(401);
    await request(admin).get("/admin/servers").set("Authorization", "Bearer wrong").expect(401);
  });

  it("refuses hosts that are not allowed", async () => {
    const { admin } = setup();
    await request(admin)
      .post("/admin/servers")
      .set(auth)
      .send({ id: "evil", url: "http://169.254.169.254:80" })
      .expect(400);
  });

  it("adds, disables and removes backends while running", async () => {
    const { admin, health, who } = setup();

    await request(admin)
      .post("/admin/servers")
      .set(auth)
      .send({ id: "b", url: pool[1].url.origin })
      .expect(201);
    expect([await who(), await who()]).toEqual(["a", "a"]); // not checked yet

    await health.checkAll();
    expect(new Set([await who(), await who()])).toEqual(new Set(["a", "b"]));

    await request(admin).patch("/admin/servers/a").set(auth).send({ enabled: false }).expect(200);
    expect([await who(), await who()]).toEqual(["b", "b"]);

    await request(admin).delete("/admin/servers/b").set(auth).expect(204);
    expect(await who()).toBeUndefined();
  });

  it("lets a request in progress finish after its backend is removed", async () => {
    const { admin, proxy } = setup();
    const slow = request(proxy)
      .get("/api/slow?ms=300")
      .then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));

    await request(admin).delete("/admin/servers/a").set(auth).expect(204);

    expect((await slow).status).toBe(200);
  });

  it("switches algorithm", async () => {
    const { admin } = setup();
    const res = await request(admin)
      .patch("/admin/algorithms")
      .set(auth)
      .send({ name: "least-connections" });
    expect(res.body.current).toBe("least-connections");
    await request(admin).patch("/admin/algorithms").set(auth).send({ name: "nope" }).expect(400);
  });
});