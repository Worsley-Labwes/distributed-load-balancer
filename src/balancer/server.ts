import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createAdminApp } from "../admin/adminApi.js";
import { Store } from "../db/store.js";
import { HealthMonitor } from "../health/healthMonitor.js";
import { MeteredBreakers, Metrics } from "../metrics/metrics.js";
import { createProxyServer } from "../proxy/proxy.js";
import { MemoryRateLimiter, type RateLimiter } from "../ratelimit/rateLimiter.js";
import { RedisRateLimiter } from "../ratelimit/redisRateLimiter.js";
import { BackendRegistry } from "../registry/backendRegistry.js";
import { protect } from "../security/protect.js";
import { SwitchableAlgorithm } from "./algorithms/switchable.js";
import { backends, config } from "./config.js";

// Load saved settings first. Without a database, the defaults in config.ts are used.
let store: Store | undefined;
let saved: Awaited<ReturnType<Store["load"]>>;
if (config.databaseUrl) {
  store = new Store(config.databaseUrl, console.log);
  try {
    await store.init();
    saved = await store.load();
    console.log(saved ? "Loaded saved settings from PostgreSQL" : "PostgreSQL connected");
  } catch (error) {
    console.log(`PostgreSQL unavailable, using defaults: ${(error as Error).message}`);
  }
}

const algorithm = new SwitchableAlgorithm(saved?.algorithm ?? config.algorithm);
const registry = new BackendRegistry(
  saved?.backends.map((b) => ({ id: b.id, url: new URL(b.url), weight: b.weight })) ?? backends,
  config.allowList,
);
for (const b of saved?.backends ?? []) {
  if (!b.enabled) registry.update(b.id, { enabled: false });
}

const saveSettings = () =>
  store?.save(
    registry.all.map((b) => ({
      id: b.id,
      url: b.url.origin,
      weight: b.weight ?? 1,
      enabled: registry.isEnabled(b.id),
    })),
    algorithm.name,
  );

const metrics = new Metrics();
const event = (line: string) => {
  metrics.event(line);
  store?.addEvent(line);
  if (/^admin: (added|updated|removed|algorithm)/.test(line)) void saveSettings();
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
  const limitStore = config.redisUrl ? "Redis" : "memory";
  console.log(
    limiter
      ? `Rate limit ${config.rateLimit.requestsPerSecond}/s, burst ${config.rateLimit.burst}, stored in ${limitStore}`
      : "Rate limiting is off",
  );
  health.start();
});

// History is written every 10 seconds, not on every request
const flush = async () => store?.flush(metrics.snapshot());
const flushTimer = setInterval(() => void flush(), 10_000);

// The admin API has its own port
const { apiKey, host: adminHost, port: adminPort } = config.admin;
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
  admin.get("/admin/events", async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
    if (!store) return void res.json(metrics.events.slice(0, limit));
    try {
      res.json(await store.recentEvents(limit));
    } catch {
      res.status(503).json({ error: "Database unavailable" });
    }
  });
  admin.get("/admin/stream", (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = () => res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    send();
    const timer = setInterval(send, 1000);
    res.on("close", () => clearInterval(timer));
  });

  admin.listen(adminPort, adminHost, (error?: Error) => {
    if (error) console.error(`Admin API failed to start: ${error.message}`);
    else console.log(`Admin API on port ${adminPort}`);
  });
} else {
  console.log("Admin API is off: set ADMIN_API_KEY to 16 or more characters");
}

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  setTimeout(() => process.exit(1), 8000).unref();
  health.stop();
  limiter?.close();
  clearInterval(flushTimer);
  await flush(); // write what is still in memory
  await store?.close();
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));