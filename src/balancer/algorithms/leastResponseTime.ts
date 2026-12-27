import type {
  Backend,
  LoadBalancingAlgorithm,
  RequestContext,
} from "../types.js";

export class LeastResponseTime implements LoadBalancingAlgorithm {
  readonly name = "least-response-time";
  private next = 0;

  select(
    backends: readonly Backend[],
    context: RequestContext,
  ): Backend | undefined {
    let best: Backend | undefined;
    let bestScore = Infinity;
    let bestIndex = 0;

    for (let i = 0; i < backends.length; i++) {
      const index = (this.next + i) % backends.length;
      const { id } = backends[index];
      // Unmeasured backends look very fast, so they get tried
      const latency = context.averageResponseTime(id) ?? 1;
      // Busy backends score worse, so one fast server isn't flooded
      const score = latency * (context.activeConnections(id) + 1);

      if (score < bestScore) {
        best = backends[index];
        bestScore = score;
        bestIndex = index;
      }
    }

    if (best) this.next = bestIndex + 1;
    return best;
  }
}
