import type { IncomingMessage, RequestListener, Server, ServerResponse } from "node:http";
import type { RateLimiter } from "../ratelimit/rateLimiter.js";
import { clientIpOf } from "../proxy/headers.js";

export interface ProtectionOptions {
  maxBodyBytes: number;
  maxUrlLength: number;
  limiter?: RateLimiter;
  log?: (line: string) => void;
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function reject(req: IncomingMessage, res: ServerResponse, status: number, message: string) {
  req.resume(); // discard any body
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify({ error: message }));
}

// Runs the checks first, then hands good requests to the proxy
export function protect(proxy: Server, options: ProtectionOptions): RequestListener {
  const { maxBodyBytes, maxUrlLength, limiter, log = () => {} } = options;

  return async (req, res) => {
    const ip = clientIpOf(req);

    // Rate limit first, so bad requests use up tokens too
    if (limiter) {
      const result = await limiter.consume(ip);
      if (res.destroyed) return; // the client left while we were waiting

      res.setHeader("X-RateLimit-Limit", result.limit);
      res.setHeader("X-RateLimit-Remaining", result.remaining);

      if (!result.allowed) {
        res.setHeader("Retry-After", result.retryAfterSeconds);
        log(`rate limited ${ip}`);
        return reject(req, res, 429, "Too many requests");
      }
    }

    if (!METHODS.has(req.method ?? "")) return reject(req, res, 405, "Method not allowed");
    if ((req.url?.length ?? 0) > maxUrlLength) return reject(req, res, 414, "URL too long");

    if (Number(req.headers["content-length"] ?? 0) > maxBodyBytes) {
      return reject(req, res, 413, "Request body too large");
    }

    // A chunked body has no declared size, so count it as it streams
    if (req.headers["transfer-encoding"]) {
      let received = 0;
      req.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > maxBodyBytes) {
          log(`body limit exceeded by ${ip}`);
          res.destroy();
          req.destroy();
        }
      });
    }

    proxy.emit("request", req, res);
  };
}