export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface BreakerOptions {
  failureThreshold: number;
  openMs: number;
  halfOpenMaxRequests: number;
  successThreshold: number;
  now?: () => number;
  log?: (line: string) => void;
}

// One permit per request: report the outcome once
export interface Permit {
  success(): void;
  failure(): void;
  release(): void; // no verdict, e.g. the client left
}

class CircuitBreaker {
  state: CircuitState = "CLOSED";
  private failures = 0;
  private successes = 0;
  private trials = 0;
  private openedAt = 0;
  private generation = 0;

  constructor(
    private readonly id: string,
    private readonly options: BreakerOptions,
  ) {}

  canRequest(): boolean {
    if (this.state === "OPEN") return this.now() - this.openedAt >= this.options.openMs;
    if (this.state === "HALF_OPEN") return this.trials < this.options.halfOpenMaxRequests;
    return true;
  }

  acquire(): Permit {
    if (this.state === "OPEN" && this.canRequest()) this.moveTo("HALF_OPEN");
    if (this.state === "HALF_OPEN") this.trials++;

    const generation = this.generation;
    let done = false;
    const settle = (outcome?: "success" | "failure") => {
      // Ignore repeats, and results from requests sent before a state change
      if (done || generation !== this.generation) return;
      done = true;
      if (this.state === "HALF_OPEN") this.trials--;
      if (outcome === "success") this.onSuccess();
      if (outcome === "failure") this.onFailure();
    };

    return {
      success: () => settle("success"),
      failure: () => settle("failure"),
      release: () => settle(),
    };
  }

  private onSuccess(): void {
    this.failures = 0;
    if (this.state !== "HALF_OPEN") return;
    this.successes++;
    if (this.successes >= this.options.successThreshold) this.moveTo("CLOSED");
  }

  private onFailure(): void {
    this.failures++;
    if (this.state === "HALF_OPEN" || this.failures >= this.options.failureThreshold) {
      this.moveTo("OPEN");
    }
  }

  private moveTo(state: CircuitState): void {
    this.state = state;
    this.generation++;
    this.failures = 0;
    this.successes = 0;
    this.trials = 0;
    if (state === "OPEN") this.openedAt = this.now();
    this.options.log?.(`circuit for ${this.id} is ${state}`);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

export class CircuitBreakers {
  private breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly options: BreakerOptions) {}

  canRequest(backendId: string): boolean {
    return this.of(backendId).canRequest();
  }

  acquire(backendId: string): Permit {
    return this.of(backendId).acquire();
  }

  state(backendId: string): CircuitState {
    return this.of(backendId).state;
  }

  forget(backendId: string): void {
    this.breakers.delete(backendId);
  }

  private of(backendId: string): CircuitBreaker {
    let breaker = this.breakers.get(backendId);
    if (!breaker) {
      breaker = new CircuitBreaker(backendId, this.options);
      this.breakers.set(backendId, breaker);
    }
    return breaker;
  }
}