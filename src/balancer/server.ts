import { createProxyServer } from "../proxy/proxy.js";
import { createAlgorithm } from "./algorithms/index.js";
import { backends, config } from "./config.js";

const algorithm = createAlgorithm(config.algorithm);
const server = createProxyServer({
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
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 15_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
