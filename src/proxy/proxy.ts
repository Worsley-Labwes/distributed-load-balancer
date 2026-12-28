import http from "node:http";
import { pipeline } from "node:stream";
import { ConnectionTracker } from "../balancer/connectionTracker.js";
import { ResponseTimeTracker } from "../balancer/responseTimeTracker.js";
import type { Backend, LoadBalancingAlgorithm } from "../balancer/types.js";
import type { HealthMonitor } from "../health/healthMonitor.js";
import type { CircuitBreakers } from "../resilience/circuitBreaker.js";
import { hasBody, isRetryable } from "../resilience/retryPolicy.js";
import { buildUpstreamHeaders, clientIpOf, stripHopByHop } from "./headers.js";

export interface ProxyOptions {
  backends: readonly Backend[];
  algorithm: LoadBalancingAlgorithm;
  connectTimeoutMs: number;
  responseTimeoutMs: number;
  health?: HealthMonitor;
  breakers?: CircuitBreakers;
  maxRetries?: number;
  log?: (line: string) => void;
}

class TimeoutError extends Error {}

function sendError(res: http.ServerResponse, status: number, message: string) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: message }));
}

export function createProxyServer(options: ProxyOptions): http.Server {
  const { backends, algorithm, health, breakers, connectTimeoutMs, responseTimeoutMs } = options;
  const maxRetries = options.maxRetries ?? 0;
  const log = options.log ?? (() => {});
  // Reuse TCP connections to the backends
  const agent = new http.Agent({ keepAlive: true });
  const connections = new ConnectionTracker();
  const responseTimes = new ResponseTimeTracker();

  const server = http.createServer((req, res) => {
    const startedAt = Date.now();

    if (!req.url?.startsWith("/")) return sendError(res, 400, "Bad request");

    const tried = new Set<string>();
    let lastBackend = "no backend";
    let cleanUp = () => {}; // frees whatever the current attempt holds

    // "close" fires after success, errors, timeouts and client disconnects
    res.on("close", () => {
      cleanUp();
      const status = res.writableFinished ? res.statusCode : "aborted";
      log(`${req.method} ${req.url} -> ${lastBackend} ${status} ${Date.now() - startedAt}ms`);
    });

    // Healthy, circuit not open, and not already tried for this request
    const available = () =>
      backends.filter(
        (b) =>
          !tried.has(b.id) &&
          (health?.isHealthy(b.id) ?? true) &&
          (breakers?.canRequest(b.id) ?? true),
      );

    const mayRetry = () =>
      isRetryable(req) && tried.size <= maxRetries && !res.destroyed && available().length > 0;

    const attempt = (): void => {
      const backend = algorithm.select(available(), {
        clientIp: clientIpOf(req),
        activeConnections: (id) => connections.get(id),
        averageResponseTime: (id) => responseTimes.get(id),
      });
      if (!backend) return sendError(res, 503, "No backend available");

      tried.add(backend.id);
      lastBackend = backend.id;
      const attemptStartedAt = Date.now();
      const permit = breakers?.acquire(backend.id);
      const release = connections.acquire(backend.id);
      let abandoned = false; // true once we have moved on to another backend

      const upstream = http.request({
        agent,
        hostname: backend.url.hostname,
        port: backend.url.port,
        method: req.method,
        path: req.url,
        headers: buildUpstreamHeaders(req),
      });

      cleanUp = () => {
        release();
        permit?.release();
        if (!res.writableFinished) upstream.destroy();
      };

      const retry = (reason: string) => {
        abandoned = true;
        release();
        log(`${backend.id} failed (${reason}), retrying elsewhere`);
        attempt();
      };

      // Fires if the socket stays silent for too long
      upstream.setTimeout(responseTimeoutMs, () => upstream.destroy(new TimeoutError()));

      upstream.on("socket", (socket) => {
        if (!socket.connecting) return; // reused connection
        const timer = setTimeout(() => upstream.destroy(new TimeoutError()), connectTimeoutMs);
        socket.once("connect", () => clearTimeout(timer));
        socket.once("close", () => clearTimeout(timer));
      });

      upstream.on("response", (upstreamRes) => {
        const status = upstreamRes.statusCode ?? 502;
        const unavailable = status >= 502 && status <= 504;
        // A fast failure must not look like a fast server
        responseTimes.record(
          backend.id,
          status >= 500 ? responseTimeoutMs : Date.now() - attemptStartedAt,
        );

        // Health: only "unavailable" statuses. Circuit breaker: every 5xx.
        if (unavailable) health?.reportFailure(backend.id, `status ${status}`);
        else health?.reportSuccess(backend.id);
        if (status >= 500) permit?.failure();
        else permit?.success();

        if (unavailable && mayRetry()) {
          upstreamRes.resume(); // discard this response
          return retry(`status ${status}`);
        }

        res.writeHead(status, stripHopByHop(upstreamRes.headers));
        pipeline(upstreamRes, res, (error) => {
          if (error) upstream.destroy();
        });
      });

      upstream.on("error", (error) => {
        if (abandoned) return;
        req.unpipe(upstream);
        req.resume(); // discard the rest of the request body

        if (res.destroyed) return; // the client already left

        const reason = error instanceof TimeoutError ? "timeout" : error.message;
        responseTimes.record(backend.id, responseTimeoutMs); // penalty
        health?.reportFailure(backend.id, reason);
        permit?.failure();

        if (res.headersSent) return void res.destroy(); // too late for an error page
        if (mayRetry()) return retry(reason);

        // Log the detail here, but show the client nothing internal
        log(`upstream error from ${backend.id}: ${reason}`);
        if (error instanceof TimeoutError) sendError(res, 504, "Gateway timeout");
        else sendError(res, 502, "Bad gateway");
      });

      if (hasBody(req)) req.pipe(upstream);
      else upstream.end();
    };

    attempt();
  });

  server.on("close", () => agent.destroy());
  return server;
}