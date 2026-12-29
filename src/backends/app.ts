import express from "express";
import { orders, products, users } from "./data.js";

export function createApp(serverId: string, latencyMs = 0) {
  const app = express();
  let requestsHandled = 0;
  // Faults we can switch on for testing
  let chaos = { rate: 0, status: 500, delayMs: 0 };

  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Server-Id", serverId);
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", serverId });
  });

  // Failure switch for testing. Refused if the request came through the balancer.
  // ?fail=true or ?rate=0.5 (share of requests that fail), ?status=503, ?delay=2000
  app.post("/_chaos", (req, res) => {
    if (req.get("x-forwarded-for")) return void res.sendStatus(404);
    const { fail, rate, status, delay } = req.query;
    chaos = {
      rate: Math.min(Math.max(Number(rate ?? (fail === "true" ? 1 : 0)) || 0, 0), 1),
      status: [500, 502, 503, 504].includes(Number(status)) ? Number(status) : 500,
      delayMs: Math.min(Math.max(Number(delay) || 0, 0), 30_000),
    };
    res.json({ serverId, ...chaos });
  });

  app.use("/api", (_req, res, next) => {
    requestsHandled++;
    const respond = () => {
      if (Math.random() < chaos.rate) {
        return void res.status(chaos.status).json({ error: "simulated failure" });
      }
      next();
    };
    const wait = latencyMs + chaos.delayMs;
    if (wait > 0) setTimeout(respond, wait);
    else respond();
  });

  app.get("/api/users", (_req, res) => {
    res.json(users);
  });

  app.get("/api/products", (_req, res) => {
    res.json(products);
  });

  app.get("/api/orders", (_req, res) => {
    res.json(orders);
  });

  // Echoes what arrived, so we can check what the proxy forwarded
  app.post("/api/orders", express.json(), (req, res) => {
    res.status(201).json({
      serverId,
      body: req.body,
      query: req.query,
      forwardedFor: req.get("x-forwarded-for") ?? null,
    });
  });

  app.get("/api/server-info", (_req, res) => {
    res.json({
      serverId,
      requestsHandled,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.get("/api/slow", (req, res) => {
    const requested = Number(req.query.ms ?? 3000);
    const delayMs = Number.isFinite(requested)
      ? Math.min(Math.max(requested, 0), 30_000)
      : 3000;
    const timer = setTimeout(() => res.json({ serverId, delayMs }), delayMs);
    res.on("close", () => clearTimeout(timer));
  });

  return app;
}