import type { Backend } from "./types.js";

export const config = {
  port: Number(process.env.LB_PORT ?? 8080),
  algorithm: process.env.LB_ALGORITHM ?? "round-robin",
  connectTimeoutMs: 2000,
  responseTimeoutMs: 10_000,
  health: {
    intervalMs: Number(process.env.HEALTH_INTERVAL_MS ?? 2000),
    timeoutMs: Number(process.env.HEALTH_TIMEOUT_MS ?? 1000),
    failureThreshold: Number(process.env.FAILURE_THRESHOLD ?? 3),
    recoveryThreshold: Number(process.env.RECOVERY_THRESHOLD ?? 2),
  },
};

const weights = [5, 3, 2, 1, 1];

export const backends: Backend[] = weights.map((weight, i) => ({
  id: `server-${i + 1}`,
  weight,
  url: new URL(`http://127.0.0.1:${3001 + i}`),
}));