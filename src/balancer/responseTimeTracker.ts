export class ResponseTimeTracker {
  private stats = new Map<string, { average: number; updatedAt: number }>();

  constructor(
    private readonly alpha = 0.3, // weight of the newest sample
    private readonly staleAfterMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  // Exponentially weighted moving average: recent samples matter most
  record(backendId: string, ms: number): void {
    const previous = this.get(backendId);
    const average =
      previous === undefined
        ? ms
        : this.alpha * ms + (1 - this.alpha) * previous;
    this.stats.set(backendId, { average, updatedAt: this.now() });
  }

  // Old data is ignored, so a backend that was slow gets another chance
  get(backendId: string): number | undefined {
    const stat = this.stats.get(backendId);
    if (!stat || this.now() - stat.updatedAt > this.staleAfterMs)
      return undefined;
    return stat.average;
  }
}
