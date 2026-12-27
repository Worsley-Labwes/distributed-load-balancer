import type {
  Backend,
  LoadBalancingAlgorithm,
  RequestContext,
} from "../types.js";

export class LeastConnections implements LoadBalancingAlgorithm {
  readonly name = "least-connections";
  private next = 0;

  select(
    backends: readonly Backend[],
    context: RequestContext,
  ): Backend | undefined {
    let best: Backend | undefined;
    let bestCount = Infinity;
    let bestIndex = 0;

    // Start at a rotating position so ties don't always go to the first server
    for (let i = 0; i < backends.length; i++) {
      const index = (this.next + i) % backends.length;
      const count = context.activeConnections(backends[index].id);

      if (count < bestCount) {
        best = backends[index];
        bestCount = count;
        bestIndex = index;
      }
    }

    if (best) this.next = bestIndex + 1;
    return best;
  }
}
