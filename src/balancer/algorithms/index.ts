import type { LoadBalancingAlgorithm } from "../types.js";
import { IpHash } from "./ipHash.js";
import { LeastConnections } from "./leastConnections.js";
import { LeastResponseTime } from "./leastResponseTime.js";
import { RandomSelection } from "./random.js";
import { RoundRobin } from "./roundRobin.js";
import { WeightedRoundRobin } from "./weightedRoundRobin.js";

const factories: Record<string, () => LoadBalancingAlgorithm> = {
  "round-robin": () => new RoundRobin(),
  "weighted-round-robin": () => new WeightedRoundRobin(),
  "least-connections": () => new LeastConnections(),
  "ip-hash": () => new IpHash(),
  random: () => new RandomSelection(),
  "least-response-time": () => new LeastResponseTime(),
};

export const algorithmNames = Object.keys(factories);

export function createAlgorithm(name: string): LoadBalancingAlgorithm {
  const factory = factories[name];
  if (!factory) {
    throw new Error(`Unknown algorithm "${name}". Use: ${Object.keys(factories).join(", ")}`);
  }
  return factory();
}