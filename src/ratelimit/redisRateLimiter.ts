import { createClient } from "redis";
import {
  MemoryRateLimiter,
  type RateLimiter,
  type RateLimitOptions,
  type RateLimitResult,
} from "./rateLimiter.js";

// Redis runs a script as one step, so two balancers can't spend the same token
const SCRIPT = `
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local time = redis.call('TIME')
local now = tonumber(time[1]) + tonumber(time[2]) / 1000000

local data = redis.call('HMGET', KEYS[1], 'tokens', 'updatedAt')
local tokens = tonumber(data[1]) or burst
local updatedAt = tonumber(data[2]) or now
tokens = math.min(burst, tokens + math.max(0, now - updatedAt) * rate)

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'updatedAt', tostring(now))
redis.call('EXPIRE', KEYS[1], math.ceil(burst / rate) + 1)
return { allowed, tostring(tokens) }
`;

export class RedisRateLimiter implements RateLimiter {
  private readonly client;
  private readonly fallback: MemoryRateLimiter;
  private usingFallback = false;

  constructor(
    url: string,
    private readonly options: RateLimitOptions,
    private readonly log: (line: string) => void = () => {},
  ) {
    this.fallback = new MemoryRateLimiter(options);
    // Fail at once while disconnected, instead of queueing requests
    this.client = createClient({ url, disableOfflineQueue: true });
    this.client.on("error", () => {}); // reported by consume()
    this.client.connect().catch(() => {});
  }

  async consume(key: string): Promise<RateLimitResult> {
    const { requestsPerSecond, burst } = this.options;
    try {
      const reply = (await this.withTimeout(
        this.client.eval(SCRIPT, {
          keys: [`ratelimit:${key}`],
          arguments: [String(requestsPerSecond), String(burst)],
        }),
      )) as [number, string];

      if (this.usingFallback) this.log("rate limiter is using Redis again");
      this.usingFallback = false;

      const allowed = Number(reply[0]) === 1;
      const tokens = Number(reply[1]);
      return {
        allowed,
        limit: burst,
        remaining: Math.floor(tokens),
        retryAfterSeconds: allowed ? 0 : Math.ceil((1 - tokens) / requestsPerSecond),
      };
    } catch {
      // Redis is down: keep limiting locally rather than failing every request
      if (!this.usingFallback) this.log("Redis unavailable, rate limiting in memory");
      this.usingFallback = true;
      return this.fallback.consume(key);
    }
  }

  close(): void {
    this.fallback.close();
    this.client.destroy();
  }

  private withTimeout<T>(promise: Promise<T>, ms = 200): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Redis timeout")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
}