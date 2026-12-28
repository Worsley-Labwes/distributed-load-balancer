import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createAdminApp } from "../admin/adminApi.js";
import { HealthMonitor } from "../health/healthMonitor.js";
import { MeteredBreakers, Metrics } from "../metrics/metrics.js";
import { createProxyServer } from "../proxy/proxy.js";
import { MemoryRateLimiter, type RateLimiter } from "../ratelimit/rateLimiter.js";
import { RedisRateLimiter } from "../ratelimit/redisRateLimiter.js";
import { BackendRegistry } from "../registry/backendRegistry.js";
import { protect } from "../security/protect.js";
import { SwitchableAlgorithm } from "./algorithms/switchable.js";
import { backends, config } from "./config.js";

const algorithm = new SwitchableAlgorithm(config.algorithm);
const registry = new BackendRegistry(backends, config.allowList);
const metrics = new Metrics();
const event = (line: string) => {
  metrics.event(line);
  console.log(line);
};
const health = new HealthMonitor(registry.all, { ...config.health, log: event });
const breakers = new MeteredBreakers({ ...config.breaker, log: event });
const proxy = createProxyServer({
  health,
  breakers,
  maxRetries: config.maxRetries,
  backends: registry.routable,
  algorithm,
  connectTimeoutMs: config.connectTimeoutMs,
  responseTimeoutMs: config.responseTimeoutMs,
  log: console.log,
});

let limiter: RateLimiter | undefined;
if (config.rateLimit.enabled) {
  limiter = config.redisUrl
    ? new RedisRateLimiter(config.redisUrl, config.rateLimit, console.log)
    : new MemoryRateLimiter(config.rateLimit);
}

const handler = protect(proxy, {
  limiter,
  maxBodyBytes: config.maxBodyBytes,
  maxUrlLength: config.maxUrlLength,
  log: console.log,
});

// Drop clients that send headers or bodies very slowly
const timeouts = { headersTimeout: 10_000, requestTimeout: 30_000 };
const { certFile, keyFile } = config.tls;
const useTls = Boolean(certFile && keyFile);

const server = useTls
  ? https.createServer(
      { ...timeouts, cert: readFileSync(certFile!), key: readFileSync(keyFile!) },
      handler,
    )
  : http.createServer(timeouts, handler);

// Count every request, including rejected ones
server.on("request", (_req, res) => metrics.track(res));

server.on("error", (error) => {
  console.error(`Load balancer failed to start: ${error.message}`);
  process.exit(1);
});

server.listen(config.port, () => {
  const scheme = useTls ? "https" : "http";
  console.log(`Load balancer on ${scheme} port ${config.port} using ${algorithm.name}`);
  console.log(
    `Health checks every ${config.health.intervalMs}ms, DOWN after ${config.health.failureThreshold} failures`,
  );
  const store = config.redisUrl ? "Redis" : "memory";
  console.log(
    limiter
      ? `Rate limit ${config.rateLimit.requestsPerSecond}/s, burst ${config.rateLimit.burst}, stored in ${store}`
      : "Rate limiting is off",
  );
  health.start();
});

// The admin API has its own port and only listens on this machine
const { apiKey, port: adminPort } = config.admin;
if (apiKey && apiKey.length >= 16) {
  const admin = createAdminApp({ apiKey, registry, health, breakers, algorithm, log: event });

  const snapshot = () => ({
    ...metrics.snapshot(),
    algorithm: algorithm.name,
    backends: registry.all.map((b) => ({
      id: b.id,
      enabled: registry.isEnabled(b.id),
      healthy: health.isHealthy(b.id),
      circuit: breakers.state(b.id),
      ...(breakers.stats.get(b.id) ?? { active: 0, requests: 0, errors: 0, ms: 0 }),
    })),
  });

  // Added after the key check, so these routes are protected too
  admin.get("/admin/metrics", (_req, res) => void res.json(snapshot()));
  admin.get("/admin/stream", (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = () => res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    send();
    const timer = setInterval(send, 1000);
    res.on("close", () => clearInterval(timer));
  });

  admin.listen(adminPort, "127.0.0.1", (error?: Error) => {
    if (error) console.error(`Admin API failed to start: ${error.message}`);
    else console.log(`Admin API on http://127.0.0.1:${adminPort}`);
  });
} else {
  console.log("Admin API is off: set ADMIN_API_KEY to 16 or more characters");
}

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  health.stop();
  limiter?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 15_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));