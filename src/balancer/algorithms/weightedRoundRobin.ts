import type { Backend, LoadBalancingAlgorithm } from "../types.js";

// "Smooth" weighted round robin, the method Nginx uses
export class WeightedRoundRobin implements LoadBalancingAlgorithm {
  readonly name = "weighted-round-robin";
  private scores = new Map<string, number>();

  select(backends: readonly Backend[]): Backend | undefined {
    let total = 0;
    let best: Backend | undefined;
    let bestScore = -Infinity;

    for (const backend of backends) {
      const weight = backend.weight ?? 1;
      const score = (this.scores.get(backend.id) ?? 0) + weight;
      this.scores.set(backend.id, score);
      total += weight;

      if (score > bestScore) {
        best = backend;
        bestScore = score;
      }
    }

    if (best) this.scores.set(best.id, bestScore - total);
    return best;
  }
}
