import { describe, expect, it } from "vitest";
import { IpHash } from "../src/balancer/algorithms/ipHash.js";
import { LeastResponseTime } from "../src/balancer/algorithms/leastResponseTime.js";
import { RandomSelection } from "../src/balancer/algorithms/random.js";
import { ResponseTimeTracker } from "../src/balancer/responseTimeTracker.js";
import type { Backend, RequestContext } from "../src/balancer/types.js";

const pool: Backend[] = ["a", "b", "c"].map((id) => ({
  id,
  url: new URL("http://127.0.0.1"),
}));

const context = (
  clientIp: string,
  times: Record<string, number> = {},
): RequestContext => ({
  clientIp,
  activeConnections: () => 0,
  averageResponseTime: (id) => times[id],
});

describe("phase 4 algorithms", () => {
  it("ip hash keeps a client on one backend", () => {
    const algorithm = new IpHash();
    const picks = Array.from(
      { length: 5 },
      () => algorithm.select(pool, context("10.0.0.7"))!.id,
    );
    expect(new Set(picks).size).toBe(1);
  });

  it("random maps its number onto the pool", () => {
    expect(new RandomSelection(() => 0).select(pool)!.id).toBe("a");
    expect(new RandomSelection(() => 0.99).select(pool)!.id).toBe("c");
  });

  it("least response time picks the fastest backend", () => {
    const times = { a: 90, b: 20, c: 50 };
    expect(new LeastResponseTime().select(pool, context("x", times))!.id).toBe(
      "b",
    );
  });
});

describe("response time tracker", () => {
  it("averages samples and forgets stale ones", () => {
    let time = 0;
    const tracker = new ResponseTimeTracker(0.5, 1000, () => time);
    tracker.record("a", 100);
    tracker.record("a", 200);
    expect(tracker.get("a")).toBe(150);

    time = 1001;
    expect(tracker.get("a")).toBeUndefined();
  });
});
