import { createHash, timingSafeEqual } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { algorithmNames } from "../balancer/algorithms/index.js";
import type { SwitchableAlgorithm } from "../balancer/algorithms/switchable.js";
import type { Backend } from "../balancer/types.js";
import type { HealthMonitor } from "../health/healthMonitor.js";
import { RegistryError, type BackendRegistry } from "../registry/backendRegistry.js";
import type { CircuitBreakers } from "../resilience/circuitBreaker.js";

export interface AdminOptions {
  apiKey: string;
  registry: BackendRegistry;
  health: HealthMonitor;
  breakers: CircuitBreakers;
  algorithm: SwitchableAlgorithm;
  log?: (line: string) => void;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

export function createAdminApp(options: AdminOptions) {
  const { registry, health, breakers, algorithm, log = () => {} } = options;
  const expected = digest(`Bearer ${options.apiKey}`);
  const app = express();
  app.disable("x-powered-by");

  // Check the key before reading anything else from the request
  app.use((req, res, next) => {
    // Comparing in constant time avoids leaking the key through timing
    if (timingSafeEqual(digest(req.get("authorization") ?? ""), expected)) return next();
    log(`admin: rejected ${req.method} ${req.path}`);
    res.status(401).json({ error: "Unauthorized" });
  });
  app.use(express.json({ limit: "10kb" }));

  const describe = (backend: Backend) => ({
    id: backend.id,
    url: backend.url.origin,
    weight: backend.weight ?? 1,
    enabled: registry.isEnabled(backend.id),
    healthy: health.isHealthy(backend.id),
    circuit: breakers.state(backend.id),
  });

  app.get("/admin/servers", (_req, res) => {
    res.json(registry.all.map(describe));
  });

  app.post("/admin/servers", (req, res) => {
    const backend = registry.add(req.body ?? {});
    health.requireChecks(backend.id); // no traffic until it passes health checks
    log(`admin: added ${backend.id}`);
    res.status(201).json(describe(backend));
  });

  app.patch("/admin/servers/:id", (req, res) => {
    const backend = registry.update(String(req.params.id), req.body ?? {});
    log(`admin: updated ${backend.id} ${JSON.stringify(req.body)}`);
    res.json(describe(backend));
  });

  app.delete("/admin/servers/:id", (req, res) => {
    const id = String(req.params.id);
    registry.remove(id);
    health.forget(id);
    breakers.forget(id);
    log(`admin: removed ${id}`);
    res.sendStatus(204);
  });

  app.get("/admin/algorithms", (_req, res) => {
    res.json({ current: algorithm.name, available: algorithmNames });
  });

  app.patch("/admin/algorithms", (req, res) => {
    const name = String(req.body?.name);
    if (!algorithmNames.includes(name)) {
      return void res.status(400).json({ error: `Use one of: ${algorithmNames.join(", ")}` });
    }
    algorithm.use(name);
    log(`admin: algorithm is now ${name}`);
    res.json({ current: name });
  });

  app.get("/admin/health", (_req, res) => {
    const healthy = registry.all.filter((b) => health.isHealthy(b.id)).length;
    res.json({ healthy, unhealthy: registry.all.length - healthy });
  });

  app.get("/admin/circuit-breakers", (_req, res) => {
    res.json(registry.all.map((b) => ({ id: b.id, state: breakers.state(b.id) })));
  });

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof RegistryError) {
      return void res.status(error.status).json({ error: error.message });
    }
    res.status(error.status ?? 500).json({ error: "Request failed" });
  };
  app.use(handleError);

  return app;
}