import http from "node:http";
import { pipeline } from "node:stream";
import { ConnectionTracker } from "../balancer/connectionTracker.js";
import { ResponseTimeTracker } from "../balancer/responseTimeTracker.js";
import type { Backend, LoadBalancingAlgorithm } from "../balancer/types.js";
import { buildUpstreamHeaders, clientIpOf, stripHopByHop } from "./headers.js";

export interface ProxyOptions {
  backends: readonly Backend[];
  algorithm: LoadBalancingAlgorithm;
  connectTimeoutMs: number;
  responseTimeoutMs: number;
  log?: (line: string) => void;
}

class TimeoutError extends Error {}

function sendError(res: http.ServerResponse, status: number, message: string) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: message }));
}

export function createProxyServer(options: ProxyOptions): http.Server {
  const {
    backends,
    algorithm,
    connectTimeoutMs,
    responseTimeoutMs,
    log = () => {},
  } = options;
  // Reuse TCP connections to the backends
  const agent = new http.Agent({ keepAlive: true });
  const connections = new ConnectionTracker();
  const responseTimes = new ResponseTimeTracker();

  const server = http.createServer((req, res) => {
    const startedAt = Date.now();

    if (!req.url?.startsWith("/")) return sendError(res, 400, "Bad request");

    const backend = algorithm.select(backends, {
      clientIp: clientIpOf(req),
      activeConnections: (id) => connections.get(id),
      averageResponseTime: (id) => responseTimes.get(id),
    });
    if (!backend) return sendError(res, 503, "No backend available");

    // "close" fires after success, errors, timeouts and client disconnects
    const release = connections.acquire(backend.id);
    res.on("close", release);

    res.on("close", () => {
      const status = res.writableFinished ? res.statusCode : "aborted";
      log(
        `${req.method} ${req.url} -> ${backend.id} ${status} ${Date.now() - startedAt}ms`,
      );
    });

    const upstream = http.request({
      agent,
      hostname: backend.url.hostname,
      port: backend.url.port,
      method: req.method,
      path: req.url,
      headers: buildUpstreamHeaders(req),
    });

    // Fires if the socket stays silent for too long
    upstream.setTimeout(responseTimeoutMs, () =>
      upstream.destroy(new TimeoutError()),
    );

    upstream.on("socket", (socket) => {
      if (!socket.connecting) return; // reused connection
      const timer = setTimeout(
        () => upstream.destroy(new TimeoutError()),
        connectTimeoutMs,
      );
      socket.once("connect", () => clearTimeout(timer));
      socket.once("close", () => clearTimeout(timer));
    });

    upstream.on("response", (upstreamRes) => {
      // A fast failure must not look like a fast server
      const failed = (upstreamRes.statusCode ?? 502) >= 500;
      responseTimes.record(
        backend.id,
        failed ? responseTimeoutMs : Date.now() - startedAt,
      );

      res.writeHead(
        upstreamRes.statusCode ?? 502,
        stripHopByHop(upstreamRes.headers),
      );
      pipeline(upstreamRes, res, (error) => {
        if (error) upstream.destroy();
      });
    });

    upstream.on("error", (error) => {
      req.unpipe(upstream);
      req.resume(); // discard the rest of the request body

      if (res.destroyed) return; // the client already left
      responseTimes.record(backend.id, responseTimeoutMs); // penalty
      if (res.headersSent) return void res.destroy(); // too late for an error page

      // Log the detail here, but show the client nothing internal
      log(
        `upstream error from ${backend.id}: ${error.message || error.constructor.name}`,
      );
      if (error instanceof TimeoutError) sendError(res, 504, "Gateway timeout");
      else sendError(res, 502, "Bad gateway");
    });

    // Client disconnected: stop the backend work too
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });

    req.pipe(upstream);
  });

  server.on("close", () => agent.destroy());
  return server;
}
