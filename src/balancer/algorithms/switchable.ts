import type { Backend, LoadBalancingAlgorithm, RequestContext } from "../types.js";
import { createAlgorithm } from "./index.js";

// The proxy holds this one object, while the algorithm inside it can change
export class SwitchableAlgorithm implements LoadBalancingAlgorithm {
  private current: LoadBalancingAlgorithm;

  constructor(name: string) {
    this.current = createAlgorithm(name);
  }

  get name(): string {
    return this.current.name;
  }

  use(name: string): void {
    this.current = createAlgorithm(name);
  }

  select(backends: readonly Backend[], context: RequestContext): Backend | undefined {
    return this.current.select(backends, context);
  }
}