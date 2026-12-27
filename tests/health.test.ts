import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/backends/app.js";
import { RoundRobin } from "../src/balancer/algorithms/roundRobin.js";
import type { Backend } from "../src/balancer/types.js";
import { HealthMonitor } from "../src/health/healthMonitor.js";
import { createProxyServer } from "../src/proxy/proxy.js";

const servers: Server[] = [];
const options = { intervalMs: 100, timeoutMs: 500, failureThreshold: 2, recoveryThreshold: 2 };

async function startBackend(id: string, port = 0): Promise<{ backend: Backend; server: Server }> {
  const server = createApp(id).listen(port);
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const actualPort = (server.address() as AddressInfo).port;
  return { backend: { id, url: new URL(`http://127.0.0.1:${actualPort}`) }, server };
}

async function stopBackend(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

afterEach(async () => {
  await Promise.all(servers.splice(0).filter((s) => s.listening).map(stopBackend));
});

describe("health monitor", () => {
  it("removes a dead backend and brings it back after recovery", async () => {
    const { backend, server } = await startBackend("a");
    const health = new HealthMonitor([backend], options);

    await stopBackend(server);
    await health.checkAll();
    expect(health.isHealthy("a")).toBe(true); // one failure is not enough
    await health.checkAll();
    expect(health.isHealthy("a")).toBe(false);

    await startBackend("a", Number(backend.url.port));
    await health.checkAll();
    expect(health.isHealthy("a")).toBe(false); // one success is not enough
    await health.checkAll();
    expect(health.isHealthy("a")).toBe(true);
  });

  it("stops routing to a backend after real requests fail", async () => {
    const good = await startBackend("good");
    const dead: Backend = { id: "dead", url: new URL("http://127.0.0.1:1") };
    const backends = [dead, good.backend];
    const health = new HealthMonitor(backends, options);
    const proxy = createProxyServer({
      backends,
      health,
      algorithm: new RoundRobin(),
      connectTimeoutMs: 500,
      responseTimeoutMs: 500,
    });

    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(proxy).get("/api/users")).status);
    }

    expect(statuses).toEqual([502, 200, 502, 200, 200, 200]);
    expect(health.isHealthy("dead")).toBe(false);
  });
});