// Load tests every algorithm and writes the measured results to reports/
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import autocannon from "autocannon";

const LB = process.env.LB_URL ?? "http://localhost:8080";
const ADMIN = `${process.env.ADMIN_URL ?? "http://127.0.0.1:9090"}/admin`;
const KEY = process.env.ADMIN_API_KEY;
const SECONDS = Number(process.env.BENCH_SECONDS ?? 10);
const LEVELS = (process.env.BENCH_LEVELS ?? "100,500,1000,5000").split(",").map(Number);
const SLOW_MS = 50;
const POOL = ["server-1", "server-2", "server-3", "server-4", "server-5"];

async function admin(path: string, method = "GET", body?: object) {
  const res = await fetch(ADMIN + path, {
    method,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Admin API returned ${res.status} for ${path}`);
  return res.json();
}

type Server = { id: string; url: string; enabled: boolean; healthy: boolean; circuit: string };
type Stat = { id: string; requests: number };

const counts = async (): Promise<Stat[]> => (await admin("/metrics")).backends;

async function settle() {
  await sleep(3000);
  for (let i = 0; i < 120; i++) {
    const servers: Server[] = await admin("/servers");
    if (servers.every((s) => !s.enabled || (s.healthy && s.circuit === "CLOSED"))) return;
    // Circuits only close when traffic arrives
    await fetch(`${LB}/api/server-info`).then((r) => r.arrayBuffer()).catch(() => {});
    await sleep(500);
  }
}

async function load(connections: number, duration: number) {
  const times: number[] = [];
  const options = { url: `${LB}/api/server-info`, connections, duration, timeout: 30 };
  const result = await new Promise<autocannon.Result>((resolve, reject) => {
    const instance = autocannon(options, (error, done) => (error ? reject(error) : resolve(done)));
    // Keep every response time, because autocannon doesn't report P95
    instance.on("response", (_client, _status, _bytes, ms) => times.push(ms));
  });
  return { result, times: times.sort((a, b) => a - b) };
}

// 1 means a perfectly even split; 1 / number of servers means one server got everything
const fairness = (values: number[]) => {
  const sum = values.reduce((a, b) => a + b, 0);
  const squares = values.reduce((a, b) => a + b * b, 0);
  return squares ? (sum * sum) / (values.length * squares) : 0;
};

async function measure(algorithm: string, connections: number) {
  await settle();
  const before = await counts();
  const { result, times } = await load(connections, SECONDS);
  const after = await counts();

  const perServer = POOL.map((id) => {
    const count = (list: Stat[]) => list.find((s) => s.id === id)?.requests ?? 0;
    return count(after) - count(before);
  });
  const total = perServer.reduce((a, b) => a + b, 0) || 1;
  const percentile = (p: number) => Math.round(times[Math.ceil(times.length * p) - 1] ?? 0);
  const failed = result.non2xx + result.errors;

  return {
    algorithm,
    connections,
    rps: Math.round(result.requests.average),
    avgMs: Math.round(times.reduce((a, b) => a + b, 0) / (times.length || 1)),
    p95: percentile(0.95),
    p99: percentile(0.99),
    errorPercent: Number(((failed / (times.length + result.errors || 1)) * 100).toFixed(2)),
    shares: perServer.map((n) => Math.round((n / total) * 100)),
    fairness: Number(fairness(perServer).toFixed(2)),
  };
}

const servers: Server[] = await admin("/servers");
const extras = servers.filter((s) => s.enabled && !POOL.includes(s.id));
const slowUrl = servers.find((s) => s.id === "server-1")!.url;
const delay = (ms: number) =>
  fetch(`${slowUrl}/_chaos?delay=${ms}`, { method: "POST" }).then((r) => r.json());
const { current, available } = await admin("/algorithms");

const profiles = [
  { name: "All servers equally fast", delayMs: 0 },
  { name: `server-1 slowed by ${SLOW_MS} ms`, delayMs: SLOW_MS },
];
const rows: (Awaited<ReturnType<typeof measure>> & { profile: string })[] = [];

try {
  for (const s of extras) await admin(`/servers/${s.id}`, "PATCH", { enabled: false });
  await load(50, 5); // warm up

  for (const profile of profiles) {
    await delay(profile.delayMs);
    for (const algorithm of available as string[]) {
      await admin("/algorithms", "PATCH", { name: algorithm });
      for (const connections of LEVELS) {
        const row = { profile: profile.name, ...(await measure(algorithm, connections)) };
        rows.push(row);
        console.log(
          `${profile.name} | ${algorithm} | ${connections} conns | ${row.rps} req/s | ` +
            `p95 ${row.p95} ms | errors ${row.errorPercent}%`,
        );
      }
    }
  }
} finally {
  await delay(0);
  await admin("/algorithms", "PATCH", { name: current });
  for (const s of extras) await admin(`/servers/${s.id}`, "PATCH", { enabled: true });
}

const report = [
  "# Benchmark results",
  "",
  `Measured ${new Date().toISOString()} on ${cpus().length} CPUs (${cpus()[0]?.model.trim()}).`,
  `${SECONDS} s per run. The load generator ran on the same machine as the system.`,
];
for (const profile of profiles) {
  report.push("", `## ${profile.name}`, "");
  report.push("| Algorithm | Connections | Req/s | Avg ms | P95 ms | P99 ms | Errors % | Share % (servers 1-5) | Fairness |");
  report.push("|---|---|---|---|---|---|---|---|---|");
  for (const r of rows.filter((row) => row.profile === profile.name)) {
    report.push(
      `| ${r.algorithm} | ${r.connections} | ${r.rps} | ${r.avgMs} | ${r.p95} | ${r.p99} | ` +
        `${r.errorPercent} | ${r.shares.join(" / ")} | ${r.fairness} |`,
    );
  }
}
mkdirSync("reports", { recursive: true });
writeFileSync("reports/benchmark.md", report.join("\n") + "\n");
console.log("\nSaved reports/benchmark.md");