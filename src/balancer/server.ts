import { HealthMonitor } from "../health/healthMonitor.js";
import { createProxyServer } from "../proxy/proxy.js";
import { CircuitBreakers } from "../resilience/circuitBreaker.js";
import { createAlgorithm } from "./algorithms/index.js";
import { backends, config } from "./config.js";

const algorithm = createAlgorithm(config.algorithm);
const health = new HealthMonitor(backends, { ...config.health, log: console.log });
const breakers = new CircuitBreakers({ ...config.breaker, log: console.log });
const server = createProxyServer({
  health,
  breakers,
  maxRetries: config.maxRetries,
  backends,
  algorithm,
  connectTimeoutMs: config.connectTimeoutMs,
  responseTimeoutMs: config.responseTimeoutMs,
  log: console.log,
});

server.on("error", (error) => {
  console.error(`Load balancer failed to start: ${error.message}`);
  process.exit(1);
});

server.listen(config.port, () => {
  console.log(`Load balancer on port ${config.port} using ${algorithm.name}`);
  console.log(
    `Health checks every ${config.health.intervalMs}ms, DOWN after ${config.health.failureThreshold} failures`,
  );
  health.start();
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  health.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 15_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));