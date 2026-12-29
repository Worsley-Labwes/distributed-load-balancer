// Breaks backends in the Docker stack one way at a time and reports what clients saw
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const LB = "http://localhost:8080";
const ADMIN = "http://127.0.0.1:9090/admin";
const SECONDS = Number(process.env.SCENARIO_SECONDS ?? 20);
const PER_SECOND = 8; // stays under the rate limit of 10 per second

const key =
  process.env.ADMIN_API_KEY ?? /^ADMIN_API_KEY=(.+)$/m.exec(readFileSync(".env", "utf8"))?.[1]?.trim();
if (!key) throw new Error("Set ADMIN_API_KEY or add it to .env");

const run = promisify(execFile);
const compose = (...args: string[]) => run("docker", ["compose", ...args]);

async function admin(path: string, method = "GET", body?: object) {
  const res = await fetch(ADMIN + path, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Admin API returned ${res.status} for ${path}`);
  return res.json();
}

// Runs inside the container, because backends are not reachable from outside
function chaos(server: number, query: string) {
  const url = `http://127.0.0.1:${3000 + server}/_chaos?${query}`;
  return compose("exec", "-T", `server-${server}`, "node", "-e", `fetch("${url}",{method:"POST"})`);
}

interface Sample {
  status: string;
  server: string;
  ms: number;
}

async function request(): Promise<Sample> {
  const start = Date.now();
  try {
    const res = await fetch(`${LB}/api/server-info`, { signal: AbortSignal.timeout(25_000) });
    await res.arrayBuffer();
    const server = res.headers.get("x-server-id") ?? "balancer";
    return { status: String(res.status), server, ms: Date.now() - start };
  } catch {
    return { status: "no response", server: "none", ms: Date.now() - start };
  }
}

const tally = (values: string[]) =>
  Object.entries(
    values.reduce<Record<string, number>>((all, v) => ({ ...all, [v]: (all[v] ?? 0) + 1 }), {}),
  )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => `${name}: ${count}`)
    .join(", ");

type State = { id: string; enabled: boolean; healthy: boolean; circuit: string };
const states = async (): Promise<State[]> => (await admin("/metrics")).backends;
const describe = (list: State[]) =>
  list
    .filter((b) => !b.healthy || b.circuit !== "CLOSED")
    .map((b) => `${b.id} ${b.healthy ? "" : "DOWN "}${b.circuit}`)
    .join(", ") || "all healthy";

async function traffic() {
  const pending: Promise<Sample>[] = [];
  const seen = new Set<string>(); // every bad state noticed during the run
  for (let i = 0; i < SECONDS * PER_SECOND; i++) {
    pending.push(request());
    if (i % PER_SECOND === 0) {
      const now = describe(await states());
      if (now !== "all healthy") seen.add(now);
    }
    await sleep(1000 / PER_SECOND);
  }
  return { samples: await Promise.all(pending), seen: [...seen] };
}

// Circuits only close when traffic arrives, so keep sending while we wait
async function recover(): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < 90_000) {
    if (describe(await states()) === "all healthy") {
      return `${Math.round((Date.now() - start) / 1000)}s`;
    }
    await request();
    await sleep(250);
  }
  return `not recovered: ${describe(await states())}`;
}

const scenarios = [
  { name: "Baseline", inject: async () => {}, revert: async () => {} },
  {
    name: "server-2 stopped (connection failures)",
    inject: () => compose("stop", "server-2"),
    revert: () => compose("start", "server-2"),
  },
  {
    name: "server-3 frozen (timeouts)",
    inject: () => compose("pause", "server-3"),
    revert: () => compose("unpause", "server-3"),
  },
  {
    name: "server-2 returns HTTP 500",
    inject: () => chaos(2, "fail=true"),
    revert: () => chaos(2, ""),
  },
  {
    name: "server-4 fails half the time (503)",
    inject: () => chaos(4, "rate=0.5&status=503"),
    revert: () => chaos(4, ""),
  },
  {
    name: "server-1 slow (2s delay)",
    inject: () => chaos(1, "delay=2000"),
    revert: () => chaos(1, ""),
  },
];

const original: string = (await admin("/algorithms")).current;
await admin("/algorithms", "PATCH", { name: "round-robin" });

const report = [`# Failure simulation, ${new Date().toISOString()}`, ""];
report.push(`${SECONDS}s per scenario at ${PER_SECOND} requests per second, round robin.`, "");

try {
  for (const scenario of scenarios) {
    console.log(`\n== ${scenario.name}`);
    await recover();
    let result: Awaited<ReturnType<typeof traffic>>;
    let recovery: string;
    try {
      await scenario.inject();
      result = await traffic();
    } finally {
      await scenario.revert(); // always undo the fault
    }
    recovery = await recover();

    const times = result.samples.map((s) => s.ms).sort((a, b) => a - b);
    const lines = [
      `- Status codes: ${tally(result.samples.map((s) => s.status))}`,
      `- Answered by: ${tally(result.samples.map((s) => s.server))}`,
      `- P95 latency: ${times[Math.ceil(times.length * 0.95) - 1]} ms`,
      `- Balancer noticed: ${result.seen.join(" | ") || "nothing"}`,
      `- Recovery after fixing: ${recovery}`,
    ];
    console.log(lines.join("\n"));
    report.push(`## ${scenario.name}`, "", ...lines, "");
  }
} finally {
  await admin("/algorithms", "PATCH", { name: original });
}

mkdirSync("reports", { recursive: true });
writeFileSync("reports/failure-report.md", report.join("\n"));
console.log("\nSaved reports/failure-report.md");