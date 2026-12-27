import { createHash } from "node:crypto";
import type {
  Backend,
  LoadBalancingAlgorithm,
  RequestContext,
} from "../types.js";

export class IpHash implements LoadBalancingAlgorithm {
  readonly name = "ip-hash";

  select(
    backends: readonly Backend[],
    context: RequestContext,
  ): Backend | undefined {
    if (backends.length === 0) return undefined;

    // Same IP gives the same number, so the same backend
    const hash = createHash("sha256")
      .update(context.clientIp)
      .digest()
      .readUInt32BE(0);
    return backends[hash % backends.length];
  }
}
