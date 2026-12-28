import http from "node:http";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { MemoryRateLimiter } from "../src/ratelimit/rateLimiter.js";
import { protect } from "../src/security/protect.js";

// A stand-in for the proxy that answers 200 to whatever gets through
const fakeProxy = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => res.end("ok"));
});

const app = (limiter?: MemoryRateLimiter) =>
  http.createServer(protect(fakeProxy, { limiter, maxBodyBytes: 100, maxUrlLength: 50 }));

describe("rate limiter", () => {
  it("allows a burst, then refills over time", async () => {
    let time = 0;
    const limiter = new MemoryRateLimiter({ requestsPerSecond: 1, burst: 2 }, () => time);

    expect((await limiter.consume("a")).allowed).toBe(true);
    expect((await limiter.consume("a")).allowed).toBe(true);
    expect((await limiter.consume("a")).allowed).toBe(false);
    expect((await limiter.consume("b")).allowed).toBe(true); // separate client

    time = 1000;
    expect((await limiter.consume("a")).allowed).toBe(true);
    limiter.close();
  });
});

describe("request protection", () => {
  it("returns 429 with headers, even if the client fakes its IP", async () => {
    const limiter = new MemoryRateLimiter({ requestsPerSecond: 1, burst: 1 });
    const server = app(limiter);

    await request(server).get("/").set("X-Forwarded-For", "1.1.1.1").expect(200);
    const res = await request(server).get("/").set("X-Forwarded-For", "2.2.2.2");

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("1");
    expect(res.headers["x-ratelimit-remaining"]).toBe("0");
    limiter.close();
  });

  it("rejects a large body", async () => {
    await request(app()).post("/").send("x".repeat(101)).expect(413);
  });

  it("rejects a long URL", async () => {
    await request(app()).get(`/${"a".repeat(60)}`).expect(414);
  });
});