import { useEffect, useState } from "react";
import { Bar, BarChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Backend = { id: string; enabled: boolean; healthy: boolean; circuit: string; active: number; requests: number; errors: number; ms: number };
type Data = { total: number; successful: number; failed: number; rateLimited: number; rps: number; avgMs: number; p95: number; p99: number; statuses: Record<string, number>; events: string[]; algorithm: string; backends: Backend[] };

const algorithms = ["round-robin", "weighted-round-robin", "least-connections", "ip-hash", "random", "least-response-time"];

export default function App() {
  const [input, setInput] = useState("");
  const [key, setKey] = useState("");
  const [data, setData] = useState<Data>();
  const [history, setHistory] = useState<{ time: string; rps: number }[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    (async () => {
      const res = await fetch("/admin/stream", { headers: { Authorization: `Bearer ${key}` }, signal: abort.signal });
      if (!res.ok) throw new Error(res.status === 401 ? "Wrong key" : `Error ${res.status}`);
      setError("");
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error("Disconnected. Press Connect again.");
        const parts = (buffer + value).split("\n\n");
        buffer = parts.pop()!;
        for (const part of parts) {
          const next: Data = JSON.parse(part.slice(6));
          setData(next);
          setHistory((h) => [...h.slice(-59), { time: new Date().toLocaleTimeString(), rps: next.rps }]);
        }
      }
    })().catch((e: Error) => {
      if (abort.signal.aborted) return;
      setError(e.message);
      setKey("");
    });
    return () => abort.abort();
  }, [key]);

  const change = (name: string) =>
    fetch("/admin/algorithms", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });

  if (!key || !data)
    return (
      <form className="m-8 flex gap-2" onSubmit={(e) => { e.preventDefault(); setKey(input); }}>
        <input type="password" placeholder="Admin key" className="rounded border p-2" value={input} onChange={(e) => setInput(e.target.value)} />
        <button className="rounded bg-blue-600 px-4 text-white">Connect</button>
        <span className="self-center text-red-600">{error}</span>
      </form>
    );

  const healthy = data.backends.filter((b) => b.healthy).length;
  const cards = {
    Requests: data.total, "Req/s": data.rps, Successful: data.successful, Failed: data.failed,
    "Rate limited": data.rateLimited, "Avg ms": data.avgMs, "P95 ms": data.p95, "P99 ms": data.p99,
    Healthy: healthy, Unhealthy: data.backends.length - healthy,
  };

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <header className="flex justify-between">
        <h1 className="text-2xl font-bold">Load Balancer</h1>
        <select className="rounded border p-2" value={data.algorithm} onChange={(e) => change(e.target.value)}>
          {algorithms.map((a) => <option key={a}>{a}</option>)}
        </select>
      </header>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {Object.entries(cards).map(([label, value]) => (
          <div key={label} className="rounded border p-3">
            <div className="text-sm text-gray-500">{label}</div>
            <div className="text-2xl font-semibold">{value}</div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={data.backends}>
            <XAxis dataKey="id" /><YAxis /><Tooltip />
            <Bar dataKey="requests" fill="#2563eb" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={history}>
            <XAxis dataKey="time" /><YAxis /><Tooltip />
            <Line dataKey="rps" dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <table className="w-full text-left">
        <thead>
          <tr>{["Server", "Status", "Circuit", "Active", "Requests", "Errors", "Avg ms"].map((t) => <th key={t}>{t}</th>)}</tr>
        </thead>
        <tbody>
          {data.backends.map((b) => (
            <tr key={b.id} className="border-t">
              <td>{b.id}</td>
              <td className={b.healthy ? "text-green-600" : "text-red-600"}>{!b.enabled ? "Disabled" : b.healthy ? "Healthy" : "Down"}</td>
              <td>{b.circuit}</td><td>{b.active}</td><td>{b.requests}</td><td>{b.errors}</td><td>{b.ms}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Status codes: {Object.entries(data.statuses).map(([s, n]) => `${s}: ${n}`).join(" · ")}</p>
      <pre className="max-h-48 overflow-auto rounded border p-3 text-sm">{data.events.join("\n") || "No events yet"}</pre>
    </main>
  );
}