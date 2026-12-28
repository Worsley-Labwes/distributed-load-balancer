export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitOptions {
  requestsPerSecond: number;
  burst: number;
}

export interface RateLimiter {
  consume(key: string): Promise<RateLimitResult>;
  close(): void;
}

// Token bucket kept in this process's memory
export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, { tokens: number; updatedAt: number }>();
  private readonly pruneTimer: NodeJS.Timeout;

  constructor(
    private readonly options: RateLimitOptions,
    private readonly now: () => number = Date.now,
  ) {
    // Forget idle clients so the map can't grow forever
    this.pruneTimer = setInterval(() => this.prune(), 60_000);
    this.pruneTimer.unref();
  }

  async consume(key: string): Promise<RateLimitResult> {
    const { requestsPerSecond, burst } = this.options;
    const now = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: burst, updatedAt: now };

    // Refill for the time that has passed, up to the burst size
    const refill = ((now - bucket.updatedAt) / 1000) * requestsPerSecond;
    let tokens = Math.min(burst, bucket.tokens + refill);

    const allowed = tokens >= 1;
    if (allowed) tokens -= 1;
    this.buckets.set(key, { tokens, updatedAt: now });

    return {
      allowed,
      limit: burst,
      remaining: Math.floor(tokens),
      retryAfterSeconds: allowed ? 0 : Math.ceil((1 - tokens) / requestsPerSecond),
    };
  }

  close(): void {
    clearInterval(this.pruneTimer);
  }

  private prune(): void {
    const fullAfterMs = (this.options.burst / this.options.requestsPerSecond) * 1000;
    for (const [key, bucket] of this.buckets) {
      if (this.now() - bucket.updatedAt > fullAfterMs) this.buckets.delete(key);
    }
  }
}