import type { Backend } from "./types.js";

export const config = {
  port: Number(process.env.LB_PORT ?? 8080),
  algorithm: process.env.LB_ALGORITHM ?? "round-robin",
  connectTimeoutMs: 2000,
  responseTimeoutMs: 10_000,
  admin: {
    host: process.env.ADMIN_HOST ?? "127.0.0.1",
    port: Number(process.env.ADMIN_PORT ?? 9090),
    apiKey: process.env.ADMIN_API_KEY,
  },
  allowList: {
    hosts: (process.env.ALLOWED_BACKEND_HOSTS ?? "127.0.0.1,localhost").split(","),
    minPort: 3001,
    maxPort: 3099,
  },
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL,
  tls: {
    certFile: process.env.TLS_CERT_FILE,
    keyFile: process.env.TLS_KEY_FILE,
  },
  rateLimit: {
    enabled: process.env.RATE_LIMIT_ENABLED !== "false",
    requestsPerSecond: Number(process.env.RATE_LIMIT_RPS ?? 10),
    burst: Number(process.env.RATE_LIMIT_BURST ?? 20),
  },
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES ?? 1_048_576), // 1 MB
  maxUrlLength: 2048,
  maxRetries: Number(process.env.MAX_RETRIES ?? 1),
  breaker: {
    failureThreshold: Number(process.env.BREAKER_FAILURES ?? 5),
    openMs: Number(process.env.BREAKER_OPEN_MS ?? 10_000),
    halfOpenMaxRequests: 1,
    successThreshold: 2,
  },
  health: {
    intervalMs: Number(process.env.HEALTH_INTERVAL_MS ?? 2000),
    timeoutMs: Number(process.env.HEALTH_TIMEOUT_MS ?? 1000),
    failureThreshold: Number(process.env.FAILURE_THRESHOLD ?? 3),
    recoveryThreshold: Number(process.env.RECOVERY_THRESHOLD ?? 2),
  },
};

// Where the backends are. Docker Compose sets BACKEND_ADDRESSES to the service names.
const addresses =
  process.env.BACKEND_ADDRESSES?.split(",") ?? [1, 2, 3, 4, 5].map((n) => `127.0.0.1:${3000 + n}`);
// How many start in the pool. Add the others through the admin API.
const initialCount = Number(process.env.INITIAL_BACKENDS ?? addresses.length);
const weights = [5, 3, 2, 1, 1];

export const backends: Backend[] = addresses.slice(0, initialCount).map((address, i) => ({
  id: `server-${i + 1}`,
  weight: weights[i] ?? 1,
  url: new URL(`http://${address}`),
}));