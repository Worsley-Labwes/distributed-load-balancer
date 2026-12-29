import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoundRobin } from "../src/balancer/algorithms/roundRobin.js";
import type { Backend } from "../src/balancer/types.js";
import { createApp } from "../src/backends/app.js";
import { MeteredBreakers } from "../src/metrics/metrics.js";
import { createProxyServer } from "../src/proxy/proxy.js";
import { MemoryRateLimiter } from "../src/ratelimit/rateLimiter.js";

const servers: Server[] = [];
const pool: Backend[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  for (const id of ["a", "b", "c"]) {
    pool.push({ id, url: new URL(await listen(http.createServer(createApp(id)))) });
  }
});

afterAll(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

function setup(backends: Backend[], timeoutMs = 300) {
  const breakers = new MeteredBreakers({
    failureThreshold: 1000,
    openMs: 1000,
    halfOpenMaxRequests: 1,
    successThreshold: 1,
  });
  const proxy = createProxyServer({
    backends,
    breakers,
    algorithm: new RoundRobin(),
    connectTimeoutMs: timeoutMs,
    responseTimeoutMs: timeoutMs,
  });
  const active = () => [...breakers.stats.values()].reduce((sum, s) => sum + s.active, 0);
  return { proxy, active };
}

describe("concurrent requests", () => {
  it("shares 150 simultaneous requests evenly", async () => {
    // Long timeouts: this test is about sharing, not speed
    const { proxy, active } = setup(pool, 10_000);
    const url = await listen(proxy);

    // Kept under 200: Windows can refuse a larger burst of new connections
    const ids = await Promise.all(
      Array.from({ length: 150 }, async () => {
        const res = await fetch(`${url}/api/server-info`);
        await res.arrayBuffer();
        return res.headers.get("x-server-id");
      }),
    );

    for (const id of ["a", "b", "c"]) expect(ids.filter((x) => x === id)).toHaveLength(50);
    expect(active()).toBe(0);
  }, 20_000);

  it("returns connection counts to zero after errors, timeouts and aborts", async () => {
    const dead: Backend = { id: "dead", url: new URL("http://127.0.0.1:1") };
    const { proxy, active } = setup([pool[0], dead]);
    const url = await listen(proxy);

    const paths = ["/api/users", "/api/slow?ms=1000", "/api/users", "/api/slow?ms=1000"];
    const finished = paths.map((path) => fetch(url + path).then((res) => res.arrayBuffer()));
    const aborted = fetch(`${url}/api/slow?ms=1000`, { signal: AbortSignal.timeout(50) }).catch(
      () => {},
    );
    await Promise.all([...finished, aborted]);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(active()).toBe(0);
  });

  it("never allows more than the burst, however many arrive at once", async () => {
    const limiter = new MemoryRateLimiter({ requestsPerSecond: 1, burst: 20 }, () => 0);
    const results = await Promise.all(Array.from({ length: 200 }, () => limiter.consume("ip")));

    expect(results.filter((r) => r.allowed)).toHaveLength(20);
    limiter.close();
  });
});

describe("response forwarding", () => {
  it("passes status, headers and a large body through unchanged", async () => {
    const big = "x".repeat(2_000_000);
    const backend = http.createServer((_req, res) => {
      res.writeHead(418, { "x-custom": "kept" });
      res.end(big);
    });
    const { proxy } = setup([{ id: "t", url: new URL(await listen(backend)) }]);

    const res = await fetch(`${await listen(proxy)}/anything`);

    expect(res.status).toBe(418);
    expect(res.headers.get("x-custom")).toBe("kept");
    expect((await res.text()).length).toBe(big.length);
  });
});