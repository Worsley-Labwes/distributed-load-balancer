import type { ServerResponse } from "node:http";
import { CircuitBreakers, type Permit } from "../resilience/circuitBreaker.js";

export class Metrics {
  private total = 0;
  private successful = 0;
  private rateLimited = 0;
  private statuses: Record<string, number> = {};
  private durations: number[] = [];
  private perSecond = new Map<number, number>();
  readonly events: string[] = [];

  track(res: ServerResponse) {
    const start = Date.now();
    res.on("close", () => {
      const status = res.writableFinished ? res.statusCode : "aborted";
      this.total++;
      this.statuses[status] = (this.statuses[status] ?? 0) + 1;
      if (typeof status === "number" && status < 400) this.successful++;
      if (status === 429) this.rateLimited++;
      this.durations.push(Date.now() - start);
      if (this.durations.length > 1000) this.durations.shift();
      const second = Math.floor(Date.now() / 1000);
      this.perSecond.set(second, (this.perSecond.get(second) ?? 0) + 1);
    });
  }

  event(line: string) {
    this.events.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
    this.events.splice(50);
  }

  snapshot() {
    const now = Math.floor(Date.now() / 1000);
    let recent = 0;
    for (const [second, count] of this.perSecond) {
      if (second < now - 10) this.perSecond.delete(second);
      else if (second < now) recent += count;
    }
    const sorted = [...this.durations].sort((a, b) => a - b);
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? 0;
    return {
      total: this.total,
      successful: this.successful,
      failed: this.total - this.successful,
      rateLimited: this.rateLimited,
      rps: recent / 10,
      avgMs: Math.round(sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1)),
      p95: percentile(0.95),
      p99: percentile(0.99),
      statuses: this.statuses,
      events: this.events,
    };
  }
}

// The proxy asks for a permit on every attempt, so we can count per backend here
export class MeteredBreakers extends CircuitBreakers {
  readonly stats = new Map<string, { active: number; requests: number; errors: number; ms: number }>();

  override acquire(id: string): Permit {
    const permit = super.acquire(id);
    const s = this.stats.get(id) ?? { active: 0, requests: 0, errors: 0, ms: 0 };
    this.stats.set(id, s);
    s.active++;
    s.requests++;
    const start = Date.now();
    let done = false;
    const finish = (answered: boolean) => {
      if (done) return;
      done = true;
      s.active--;
      if (answered) s.ms = Math.round(s.ms ? s.ms * 0.7 + (Date.now() - start) * 0.3 : Date.now() - start);
    };
    return {
      success: () => { finish(true); permit.success(); },
      failure: () => { if (!done) s.errors++; finish(true); permit.failure(); },
      release: () => { finish(false); permit.release(); },
    };
  }
}