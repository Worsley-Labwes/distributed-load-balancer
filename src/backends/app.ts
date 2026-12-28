import express from "express";
import { orders, products, users } from "./data.js";

export function createApp(serverId: string, latencyMs = 0) {
  const app = express();
  let requestsHandled = 0;
  let failing = false;

  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Server-Id", serverId);
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", serverId });
  });

  // Failure switch for testing. Refused if the request came through the balancer.
  app.post("/_chaos", (req, res) => {
    if (req.get("x-forwarded-for")) return void res.sendStatus(404);
    failing = req.query.fail === "true";
    res.json({ serverId, failing });
  });

  app.use("/api", (_req, res, next) => {
    requestsHandled++;
    if (failing) return void res.status(500).json({ error: "simulated failure" });
    if (latencyMs > 0) setTimeout(next, latencyMs);
    else next();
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