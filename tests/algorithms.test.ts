import { describe, expect, it } from "vitest";
import { LeastConnections } from "../src/balancer/algorithms/leastConnections.js";
import { WeightedRoundRobin } from "../src/balancer/algorithms/weightedRoundRobin.js";
import { ConnectionTracker } from "../src/balancer/connectionTracker.js";
import type { Backend, RequestContext } from "../src/balancer/types.js";

const backend = (id: string, weight?: number): Backend => ({
  id,
  weight,
  url: new URL("http://127.0.0.1"),
});

const contextFor = (tracker: ConnectionTracker): RequestContext => ({
  clientIp: "127.0.0.1",
  activeConnections: (id) => tracker.get(id),
  averageResponseTime: () => undefined,
});

describe("weighted round robin", () => {
  it("splits traffic by weight and spreads it out", () => {
    const algorithm = new WeightedRoundRobin();
    const pool = [backend("a", 5), backend("b", 3), backend("c", 2)];
    const picks = Array.from({ length: 10 }, () => algorithm.select(pool)!.id);

    expect(picks.join("")).toBe("abcaabacba");
  });
});

describe("least connections", () => {
  it("picks the least busy backend", () => {
    const tracker = new ConnectionTracker();
    tracker.acquire("a");
    tracker.acquire("a");
    tracker.acquire("b");
    const pool = [backend("a"), backend("b"), backend("c")];

    expect(new LeastConnections().select(pool, contextFor(tracker))!.id).toBe(
      "c",
    );
  });

  it("rotates between tied backends", () => {
    const algorithm = new LeastConnections();
    const context = contextFor(new ConnectionTracker());
    const pool = [backend("a"), backend("b")];
    const picks = Array.from(
      { length: 4 },
      () => algorithm.select(pool, context)!.id,
    );

    expect(picks).toEqual(["a", "b", "a", "b"]);
  });
});

describe("connection tracker", () => {
  it("releases only once", () => {
    const tracker = new ConnectionTracker();
    const release = tracker.acquire("a");
    tracker.acquire("a");
    release();
    release();

    expect(tracker.get("a")).toBe(1);
  });
});
