import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { MeteredBreakers, Metrics } from "../src/metrics/metrics.js";

function finish(metrics: Metrics, statusCode: number) {
  const res = Object.assign(new EventEmitter(), { statusCode, writableFinished: true });
  metrics.track(res as unknown as ServerResponse);
  res.emit("close");
}

describe("metrics", () => {
  it("counts successes, failures and rate limited requests", () => {
    const metrics = new Metrics();
    for (const status of [200, 201, 429, 502]) finish(metrics, status);

    expect(metrics.snapshot()).toMatchObject({
      total: 4,
      successful: 2,
      failed: 2,
      rateLimited: 1,
      statuses: { 200: 1, 201: 1, 429: 1, 502: 1 },
    });
  });

  it("counts each backend attempt once", () => {
    const breakers = new MeteredBreakers({
      failureThreshold: 5,
      openMs: 1000,
      halfOpenMaxRequests: 1,
      successThreshold: 1,
    });
    const permit = breakers.acquire("a");
    permit.failure();
    permit.release();

    expect(breakers.stats.get("a")).toMatchObject({ active: 0, requests: 1, errors: 1 });
  });
});