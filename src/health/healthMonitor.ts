import type { Backend } from "../balancer/types.js";

export interface HealthOptions {
  intervalMs: number;
  timeoutMs: number;
  failureThreshold: number;
  recoveryThreshold: number;
  log?: (line: string) => void;
}

interface State {
  healthy: boolean;
  activeFailures: number;
  passiveFailures: number;
  successes: number;
}

export class HealthMonitor {
  private states = new Map<string, State>();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly backends: readonly Backend[],
    private readonly options: HealthOptions,
  ) {}

  isHealthy(backendId: string): boolean {
    return this.stateOf(backendId).healthy;
  }

  // A new backend starts as down until it passes enough health checks
  requireChecks(backendId: string): void {
    const state = this.stateOf(backendId);
    state.healthy = false;
    state.successes = 0;
  }

  forget(backendId: string): void {
    this.states.delete(backendId);
  }

  // Passive check: a real request worked
  reportSuccess(backendId: string): void {
    this.stateOf(backendId).passiveFailures = 0;
  }

  // Passive check: a real request failed
  reportFailure(backendId: string, reason: string): void {
    const state = this.stateOf(backendId);
    if (!state.healthy) return;

    state.passiveFailures++;
    if (state.passiveFailures >= this.options.failureThreshold) {
      this.markDown(backendId, `request failures, last: ${reason}`);
    }
  }

  // Active check: ask every backend how it is
  async checkAll(): Promise<void> {
    await Promise.all(this.backends.map((backend) => this.check(backend)));
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    // The next round is scheduled only after this one ends, so rounds never overlap
    const loop = async () => {
      await this.checkAll();
      if (this.running) this.timer = setTimeout(loop, this.options.intervalMs);
    };
    void loop();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
  }

  private async check(backend: Backend): Promise<void> {
    try {
      const response = await fetch(new URL("/health", backend.url), {
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      await response.body?.cancel();
      if (!this.backends.includes(backend)) return; // removed while we waited
      if (!response.ok) throw new Error(`status ${response.status}`);
      this.recordCheckSuccess(backend.id);
    } catch (error) {
      if (!this.backends.includes(backend)) return;
      this.recordCheckFailure(backend.id, error instanceof Error ? error.message : String(error));
    }
  }

  private recordCheckSuccess(backendId: string): void {
    const state = this.stateOf(backendId);
    state.activeFailures = 0;
    if (state.healthy) return;

    state.successes++;
    if (state.successes >= this.options.recoveryThreshold) {
      state.healthy = true;
      state.passiveFailures = 0;
      this.options.log?.(`${backendId} is UP`);
    }
  }

  private recordCheckFailure(backendId: string, reason: string): void {
    const state = this.stateOf(backendId);
    state.successes = 0; // recovery needs successes in a row
    if (!state.healthy) return;

    state.activeFailures++;
    if (state.activeFailures >= this.options.failureThreshold) {
      this.markDown(backendId, `health checks, last: ${reason}`);
    }
  }

  private markDown(backendId: string, reason: string): void {
    const state = this.stateOf(backendId);
    state.healthy = false;
    state.successes = 0;
    this.options.log?.(`${backendId} is DOWN (${reason})`);
  }

  private stateOf(backendId: string): State {
    let state = this.states.get(backendId);
    if (!state) {
      state = { healthy: true, activeFailures: 0, passiveFailures: 0, successes: 0 };
      this.states.set(backendId, state);
    }
    return state;
  }
}