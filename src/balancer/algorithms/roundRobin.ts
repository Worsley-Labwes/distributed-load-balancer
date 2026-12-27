import type { Backend, LoadBalancingAlgorithm } from "../types.js";

export class RoundRobin implements LoadBalancingAlgorithm {
  readonly name = "round-robin";
  private next = 0;

  select(backends: readonly Backend[]): Backend | undefined {
    if (backends.length === 0) return undefined;

    const index = this.next % backends.length;
    this.next = index + 1;
    return backends[index];
  }
}
