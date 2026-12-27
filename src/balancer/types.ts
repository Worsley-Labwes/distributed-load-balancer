export interface Backend {
  id: string;
  url: URL;
  weight?: number; // defaults to 1
}

export interface RequestContext {
  clientIp: string;
  activeConnections(backendId: string): number;
  averageResponseTime(backendId: string): number | undefined;
}

export interface LoadBalancingAlgorithm {
  readonly name: string;
  select(
    backends: readonly Backend[],
    context: RequestContext,
  ): Backend | undefined;
}
