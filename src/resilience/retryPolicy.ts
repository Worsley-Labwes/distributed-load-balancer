import type { IncomingMessage } from "node:http";

// Safe to repeat: these methods only read
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function hasBody(req: IncomingMessage): boolean {
  if (req.headers["transfer-encoding"]) return true;
  return Number(req.headers["content-length"] ?? 0) > 0;
}

// A body is streamed once and not stored, so it can't be sent again
export function isRetryable(req: IncomingMessage): boolean {
  return SAFE_METHODS.has(req.method ?? "") && !hasBody(req);
}