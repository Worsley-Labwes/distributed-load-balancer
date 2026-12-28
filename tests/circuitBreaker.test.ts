import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/backends/app.js";
import { RoundRobin } from "../src/balancer/algorithms/roundRobin.js";
import type { Backend } from "../src/balancer/types.js";
import { createProxyServer } from "../src/proxy/proxy.js";
import { CircuitBreakers } from "../src/resilience/circuitBreaker.js";

const options = { failureThreshold: 2, openMs: 1000, halfOpenMaxRequests: 1, successThreshold: 2 };

describe("circuit breaker", () => {
  it("opens, tests the backend, then closes", () => {
    let time = 0;
    const breakers = new CircuitBreakers({ ...options, now: () => time });

    breakers.acquire("a").failure();
    breakers.acquire("a").failure();
    expect(breakers.state("a")).toBe("OPEN");
    expect(breakers.canRequest("a")).toBe(false);

    time = 1000;
    const trial = breakers.acquire("a");
    expect(breakers.state("a")).toBe("HALF_OPEN");
    expect(breakers.canRequest("a")).toBe(false); // only one trial at a time
    trial.success();
    breakers.acquire("a").success();
    expect(breakers.state("a")).toBe("CLOSED");
  });

  it("reopens if a trial request fails", () => {
    let time = 0;
    const breakers = new CircuitBreakers({ ...options, now: () => time });
    breakers.acquire("a").failure();
    breakers.acquire("a").failure();

    time = 1000;
    breakers.acquire("a").failure();
    expect(breakers.state("a")).toBe("OPEN");
  });
});

describe("proxy fault tolerance", () => {
  let server: Server;
  let good: Backend;
  const dead: Backend = { id: "dead", url: new URL("http://127.0.0.1:1") };

  beforeAll(async () => {
    server = createApp("good").listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    good = { id: "good", url: new URL(`http://127.0.0.1:${port}`) };
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const proxyFor = (backends: Backend[], breakers?: CircuitBreakers) =>
    createProxyServer({
      backends,
      breakers,
      algorithm: new RoundRobin(),
      connectTimeoutMs: 500,
      responseTimeoutMs: 500,
      maxRetries: 1,
    });

  it("retries a GET on another backend", async () => {
    const res = await request(proxyFor([dead, good])).get("/api/users");
    expect(res.status).toBe(200);
  });

  it("never retries a POST", async () => {
    const res = await request(proxyFor([dead, good])).post("/api/orders").send({ a: 1 });
    expect(res.status).toBe(502);
  });

  it("stops calling a backend once its circuit is open", async () => {
    const breakers = new CircuitBreakers(options);
    const proxy = proxyFor([dead], breakers);

    expect((await request(proxy).get("/api/users")).status).toBe(502);
    expect((await request(proxy).get("/api/users")).status).toBe(502);
    expect((await request(proxy).get("/api/users")).status).toBe(503);
  });

  it("does not let clients use the failure switch", async () => {
    const res = await request(proxyFor([good])).post("/_chaos?fail=true");
    expect(res.status).toBe(404);
  });
});