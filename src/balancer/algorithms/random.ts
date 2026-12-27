import type { Backend, LoadBalancingAlgorithm } from "../types.js";

export class RandomSelection implements LoadBalancingAlgorithm {
  readonly name = "random";

  // Tests can pass in a predictable number generator
  constructor(private readonly random: () => number = Math.random) {}

  select(backends: readonly Backend[]): Backend | undefined {
    return backends[Math.floor(this.random() * backends.length)];
  }
}
