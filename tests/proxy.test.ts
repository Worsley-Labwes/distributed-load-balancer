import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/backends/app.js";
import { RoundRobin } from "../src/balancer/algorithms/roundRobin.js";
import type { Backend } from "../src/balancer/types.js";
import { createProxyServer } from "../src/proxy/proxy.js";

const servers: Server[] = [];
let pool: Backend[] = [];

const proxyFor = (backends: Backend[], responseTimeoutMs = 2000) =>
  createProxyServer({
    backends,
    algorithm: new RoundRobin(),
    connectTimeoutMs: 1000,
    responseTimeoutMs,
  });

beforeAll(async () => {
  pool = await Promise.all(
    ["a", "b", "c"].map(async (id) => {
      const server = createApp(id).listen(0); // 0 = any free port
      servers.push(server);
      await new Promise((resolve) => server.once("listening", resolve));
      const { port } = server.address() as AddressInfo;
      return { id, url: new URL(`http://127.0.0.1:${port}`) };
    }),
  );
});

afterAll(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

describe("reverse proxy", () => {
  it("rotates through the backends", async () => {
    const proxy = proxyFor(pool);
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      seen.push((await request(proxy).get("/api/server-info")).body.serverId);
    }
    expect(seen).toEqual(["a", "b", "c", "a", "b", "c"]);
  });

  it("forwards body and query, and replaces a spoofed client IP", async () => {
    const res = await request(proxyFor(pool))
      .post("/api/orders?source=web")
      .set("X-Forwarded-For", "1.2.3.4")
      .send({ productId: 2 });

    expect(res.status).toBe(201);
    expect(res.body.body).toEqual({ productId: 2 });
    expect(res.body.query).toEqual({ source: "web" });
    expect(res.body.forwardedFor).toBe("127.0.0.1");
  });

  it("returns 502 when the backend is down", async () => {
    const dead = [{ id: "dead", url: new URL("http://127.0.0.1:1") }];
    const res = await request(proxyFor(dead))
      .post("/api/orders")
      .send({ a: 1 });
    expect(res.status).toBe(502);
  });

  it("returns 504 when the backend is too slow", async () => {
    const res = await request(proxyFor(pool, 100)).get("/api/slow?ms=1000");
    expect(res.status).toBe(504);
  });

  it("returns 503 with an empty pool", async () => {
    const res = await request(proxyFor([])).get("/api/users");
    expect(res.status).toBe(503);
  });
});
