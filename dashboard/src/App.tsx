import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Backend = { id: string; enabled: boolean; healthy: boolean; circuit: string; active: number; requests: number; errors: number; ms: number };
type Data = { total: number; successful: number; failed: number; rateLimited: number; rps: number; avgMs: number; p95: number; p99: number; statuses: Record<string, number>; events: string[]; algorithm: string; backends: Backend[] };

const algorithms: Record<string, [string, string]> = {
  "round-robin": ["In turn", "Each server takes the next request."],
  "weighted-round-robin": ["Weighted", "Stronger servers take a bigger share."],
  "least-connections": ["Least busy", "The server with the fewest open requests goes next."],
  "ip-hash": ["Sticky", "Each visitor stays on the same server."],
  random: ["Random", "Any healthy server, picked by chance."],
  "least-response-time": ["Fastest", "Favours servers that have been answering quickly."],
};

const card = "rounded-3xl bg-cream p-5 shadow-[0_10px_30px_-18px_rgba(43,33,28,.35)]";
const heading = "font-display text-lg font-bold";

export default function App() {
  const [key, setKey] = useState(() => sessionStorage.getItem("key") ?? "");
  const [input, setInput] = useState("");
  const [data, setData] = useState<Data>();
  const [history, setHistory] = useState<{ time: string; rps: number }[]>([]);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Overview");
  const [toast, setToast] = useState("");
  const [removing, setRemoving] = useState("");
  const [server, setServer] = useState({ id: "", url: "" });

  // Live updates, reconnecting by itself if the balancer restarts
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    (async () => {
      while (!abort.signal.aborted) {
        try {
          const res = await fetch("/admin/stream", { headers: { Authorization: `Bearer ${key}` }, signal: abort.signal });
          if (res.status === 401) {
            sessionStorage.removeItem("key");
            setError("That key didn't work. Check ADMIN_API_KEY in your .env file.");
            return setKey("");
          }
          if (!res.ok) throw new Error();
          sessionStorage.setItem("key", key);
          const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const parts = (buffer + value).split("\n\n");
            buffer = parts.pop()!;
            for (const part of parts) {
              const next: Data = JSON.parse(part.slice(6));
              setData(next);
              setLive(true);
              setHistory((h) => [...h.slice(-59), { time: new Date().toLocaleTimeString(), rps: next.rps }]);
            }
          }
        } catch {
          if (abort.signal.aborted) return;
        }
        setLive(false);
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    return () => abort.abort();
  }, [key]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  async function call(path: string, method: string, done: string, body?: object) {
    try {
      const res = await fetch(`/admin/${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setToast(done);
      return true;
    } catch (e) {
      setToast(`Couldn't do that. ${(e as Error).message}`);
      return false;
    }
  }

  if (!key)
    return (
      <main className="grid min-h-screen place-items-center p-6">
        <form className={`${card} w-full max-w-sm space-y-4`} onSubmit={(e) => { e.preventDefault(); setError(""); setKey(input); }}>
          <h1 className="font-display text-3xl font-bold">Load balancer</h1>
          <label className="block text-sm">Admin key
            <input type="password" required autoFocus value={input} onChange={(e) => setInput(e.target.value)} className="mt-1 w-full rounded-full border border-mocha/40 bg-white px-4 py-3" />
          </label>
          {error && <p role="alert" className="text-sm text-terra">{error}</p>}
          <button className="w-full rounded-full bg-terra py-3 font-semibold text-white">Open dashboard</button>
        </form>
      </main>
    );

  if (!data)
    return (
      <main className="mx-auto max-w-5xl space-y-4 p-6" aria-label="Connecting">
        {[40, 72, 56].map((h) => <div key={h} style={{ height: h * 4 }} className="animate-pulse rounded-3xl bg-cream motion-reduce:animate-none" />)}
      </main>
    );

  const enabled = data.backends.filter((b) => b.enabled);
  const up = enabled.filter((b) => b.healthy).length;
  const success = data.total ? data.successful / data.total : 1;
  const score = Math.round(100 * success * (enabled.length ? up / enabled.length : 0));
  // Nothing measured yet, and no server is down
  const waiting = data.total === 0 && enabled.length > 0 && up === enabled.length;
  const mood = waiting ? "Waiting for traffic" : score >= 95 ? "Everything is running well" : score >= 70 ? "Running, with some trouble" : "Needs attention";
  const orb = waiting ? "#a47864" : score >= 70 ? "#4f7a52" : "#c0502a";
  const share = data.backends.reduce((sum, b) => sum + b.requests, 0) || 1;

  const addServer = async (e: FormEvent) => {
    e.preventDefault();
    if (await call("servers", "POST", `Added ${server.id}. It joins after passing health checks.`, server)) setServer({ id: "", url: "" });
  };

  return (
    <main className="mx-auto max-w-5xl space-y-5 p-4 pb-24 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold">Load balancer</h1>
          <p className={`text-sm ${live ? "text-leaf" : "text-terra"}`}>● {live ? "Live" : "Reconnecting…"}</p>
        </div>
        <Segmented options={["Overview", "Servers", "Activity"]} value={tab} onChange={setTab} />
      </header>

      {tab === "Overview" && <>
        <section className={`${card} flex flex-col items-center gap-6 md:flex-row md:justify-between`}>
          <div className="flex items-center gap-6">
            <div aria-hidden className="size-32 shrink-0 rounded-full shadow-xl transition-all duration-700"
              style={{ background: `radial-gradient(circle at 32% 28%, #fff 0, transparent 35%), conic-gradient(from 200deg, #a47864, #f3ece4, ${orb}, #2b211c, #a47864)` }} />
            <div title="Successful requests × share of enabled servers that are healthy">
              <p className="text-sm text-terra">Health score</p>
              <p className="font-display text-7xl font-bold leading-none">{waiting ? "–" : score}</p>
              <p className="text-sm">{mood}</p>
            </div>
          </div>
          <div className="flex gap-3">
            <Pill label="Success" value={data.total ? `${(success * 100).toFixed(1)}%` : "–"} />
            <Pill label="Servers up" value={`${up}/${enabled.length}`} />
            <Pill label="95% within" value={data.total ? `${data.p95} ms` : "–"} />
          </div>
        </section>

        <section className={card}>
          <h2 className={heading}>How requests are shared</h2>
          <div className="my-3">
            <Segmented options={Object.keys(algorithms)} value={data.algorithm}
              label={(a) => <>{algorithms[a][0]}<span className="block text-xs font-normal opacity-70">{a}</span></>}
              onChange={(name) => call("algorithms", "PATCH", `Switched to ${algorithms[name][0]}`, { name })} />
          </div>
          <p className="mb-4 text-sm text-mocha">{algorithms[data.algorithm]?.[1]}</p>
          {data.backends.map((b) => (
            <div key={b.id} className="mb-2 flex items-center gap-3 text-sm">
              <span className="w-20">{b.id}</span>
              <div className="h-3 flex-1 rounded-full bg-oat">
                <div className={`h-3 rounded-full transition-all duration-700 ${b.healthy && b.enabled ? "bg-terra" : "bg-mocha/40"}`} style={{ width: `${(b.requests / share) * 100}%` }} />
              </div>
              <span className="w-10 text-right">{Math.round((b.requests / share) * 100)}%</span>
            </div>
          ))}
        </section>

        <section className={card}>
          <div className="flex justify-between">
            <h2 className={heading}>Traffic</h2>
            <p className="font-display text-2xl font-bold">{data.rps} <span className="text-sm font-normal">requests a second</span></p>
          </div>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={history}>
              <XAxis dataKey="time" hide /><YAxis width={32} axisLine={false} tickLine={false} /><Tooltip />
              <Area dataKey="rps" name="Requests/s" type="monotone" stroke="#c0502a" strokeWidth={2} fill="#c0502a" fillOpacity={0.15} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
          <div className="mt-3 flex flex-wrap gap-2 text-sm">
            {[["Total", data.total], ["Failed", data.failed], ["Rate limited", data.rateLimited], ["Average ms", data.avgMs], ["99% within ms", data.p99], ...Object.entries(data.statuses).map(([s, n]) => [`Status ${s}`, n])].map(([label, n]) => (
              <span key={label} className="rounded-full bg-oat px-3 py-1">{label} <b>{n.toLocaleString()}</b></span>
            ))}
          </div>
        </section>
      </>}

      {tab === "Servers" && <>
        <div className="grid gap-4 sm:grid-cols-2">
          {data.backends.map((b) => {
            const [status, tone] = !b.enabled ? ["Paused", "bg-oat text-mocha"] : !b.healthy ? ["Down", "bg-terra text-white"] : b.circuit !== "CLOSED" ? ["Recovering", "bg-terra/15 text-terra"] : ["Healthy", "bg-leaf/15 text-leaf"];
            return (
              <article key={b.id} className={card}>
                <div className="flex items-center justify-between">
                  <h2 className={heading}>{b.id}</h2>
                  <span className={`rounded-full px-3 py-1 text-xs font-semibold ${tone}`}>{status}</span>
                </div>
                <dl className="my-4 grid grid-cols-4 text-center">
                  {[["Requests", b.requests], ["Errors", b.errors], ["Open", b.active], ["Avg ms", b.ms]].map(([label, n]) => (
                    <div key={label}><dd className="font-display text-xl font-bold">{n}</dd><dt className="text-xs text-mocha">{label}</dt></div>
                  ))}
                </dl>
                <div className="flex items-center justify-between text-sm">
                  <button role="switch" aria-checked={b.enabled} className="flex items-center gap-2"
                    onClick={() => call(`servers/${b.id}`, "PATCH", `${b.enabled ? "Paused" : "Resumed"} ${b.id}`, { enabled: !b.enabled })}>
                    <span className={`h-6 w-11 rounded-full p-1 transition-colors ${b.enabled ? "bg-leaf" : "bg-mocha/40"}`}>
                      <span className={`block size-4 rounded-full bg-white transition-transform ${b.enabled ? "translate-x-5" : ""}`} />
                    </span>
                    Receives traffic
                  </button>
                  <button className="text-terra underline" onClick={() => setRemoving(b.id)}>Remove</button>
                </div>
              </article>
            );
          })}
        </div>
        <form onSubmit={addServer} className={`${card} flex flex-wrap items-end gap-3`}>
          <h2 className={`${heading} w-full`}>Add a server</h2>
          <Field label="Name" value={server.id} placeholder="server-6" onChange={(id) => setServer({ ...server, id })} />
          <Field label="Address" value={server.url} placeholder="http://server-6:3006" onChange={(url) => setServer({ ...server, url })} />
          <button className="rounded-full bg-terra px-6 py-2 font-semibold text-white">Add server</button>
        </form>
      </>}

      {tab === "Activity" && (
        <section className={card}>
          <h2 className={heading}>Recent activity</h2>
          {data.events.length === 0 && <p className="py-8 text-center text-mocha">Nothing yet. Pause a server or switch method and it will show up here.</p>}
          <ul>
            {data.events.map((line, i) => {
              const [time, ...rest] = line.split("  ");
              const text = rest.join("  ");
              const dot = /DOWN|OPEN|rejected/.test(text) ? "bg-terra" : /UP|CLOSED/.test(text) ? "bg-leaf" : "bg-mocha";
              return (
                <li key={i} className="flex gap-3 border-t border-oat py-3 text-sm first:border-0">
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${dot}`} />
                  <span className="flex-1">{text}</span>
                  <time className="text-mocha">{time}</time>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {removing && (
        <dialog ref={(el) => { if (el && !el.open) el.showModal(); }} onClose={() => setRemoving("")} className={`${card} m-auto max-w-sm backdrop:bg-espresso/50`}>
          <h2 className={heading}>Remove {removing}?</h2>
          <p className="my-3 text-sm">It stops getting new requests. Requests already running will finish.</p>
          <div className="flex justify-end gap-2">
            <button className="rounded-full bg-oat px-5 py-2" onClick={() => setRemoving("")}>Keep server</button>
            <button className="rounded-full bg-terra px-5 py-2 text-white" onClick={() => { call(`servers/${removing}`, "DELETE", `Removed ${removing}`); setRemoving(""); }}>Remove server</button>
          </div>
        </dialog>
      )}

      {toast && <p role="status" className="fixed inset-x-4 bottom-4 mx-auto max-w-md rounded-full bg-espresso px-5 py-3 text-center text-sm text-cream shadow-xl">{toast}</p>}
    </main>
  );
}

function Segmented({ options, value, onChange, label = (o) => o }: { options: string[]; value: string; onChange: (v: string) => void; label?: (o: string) => ReactNode }) {
  return (
    <div className="inline-flex flex-wrap gap-1 rounded-3xl bg-mocha/15 p-1">
      {options.map((o) => (
        <button key={o} aria-pressed={o === value} onClick={() => onChange(o)}
          className={`whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium transition-colors ${o === value ? "bg-espresso text-cream" : "hover:bg-cream"}`}>
          {label(o)}
        </button>
      ))}
    </div>
  );
}

function Pill({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-center">
      <p className="rounded-full border border-terra/50 px-4 py-2 font-display font-bold">{value}</p>
      <p className="mt-1 text-xs text-mocha">{label}</p>
    </div>
  );
}

function Field({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange: (v: string) => void }) {
  return (
    <label className="min-w-40 flex-1 text-sm">{label}
      <input required value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="mt-1 w-full rounded-full border border-mocha/40 bg-white px-4 py-2" />
    </label>
  );
}