import { createApp } from "./app.js";

const serverId = process.argv[2] ?? "server-1";
const port = Number(process.argv[3] ?? 3001);

// Lets us make one backend artificially slow
const latencyMs = process.env.SLOW_SERVER === serverId ? 300 : 0;

const server = createApp(serverId, latencyMs).listen(port, (error?: Error) => {
  if (error) {
    console.error(`${serverId} failed to start: ${error.message}`);
    process.exit(1);
  }
  console.log(`${serverId} listening on port ${port}`);
});

// Keep idle connections open so the balancer can reuse them safely
server.keepAliveTimeout = 65_000;

function shutdown(signal: string) {
  console.log(`${serverId} received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
