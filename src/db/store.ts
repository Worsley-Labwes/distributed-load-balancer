import pg from "pg";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS backends (
  id      text PRIMARY KEY,
  url     text NOT NULL UNIQUE,
  weight  integer NOT NULL CHECK (weight BETWEEN 1 AND 100),
  enabled boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL,
  category text NOT NULL,
  message  text NOT NULL
);
CREATE INDEX IF NOT EXISTS events_category_at ON events (category, at DESC);
CREATE TABLE IF NOT EXISTS traffic_stats (
  at           timestamptz PRIMARY KEY DEFAULT now(),
  requests     integer NOT NULL,
  failed       integer NOT NULL,
  rate_limited integer NOT NULL,
  p95_ms       integer NOT NULL,
  p99_ms       integer NOT NULL
);`;

export interface StoredBackend {
  id: string;
  url: string;
  weight: number;
  enabled: boolean;
}

export interface Totals {
  total: number;
  failed: number;
  rateLimited: number;
  p95: number;
  p99: number;
}

interface Event {
  at: Date;
  category: string;
  message: string;
}

function categorise(message: string): string {
  if (message.startsWith("admin:")) return "admin";
  if (message.startsWith("circuit")) return "circuit";
  if (/ is (UP|DOWN)/.test(message)) return "health";
  return "other";
}

export class Store {
  private readonly pool: pg.Pool;
  private queue: Event[] = [];
  private saving: Promise<void> = Promise.resolve();
  private previous = { total: 0, failed: 0, rateLimited: 0 };

  constructor(
    connectionString: string,
    private readonly log: (line: string) => void = console.error,
  ) {
    this.pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 2000 });
    // Without this, a database restart would crash the balancer
    this.pool.on("error", (error) => this.log(`database: ${error.message}`));
  }

  async init(): Promise<void> {
    await this.pool.query(SCHEMA);
  }

  // Returns nothing until something has been saved
  async load(): Promise<{ backends: StoredBackend[]; algorithm: string } | undefined> {
    const setting = await this.pool.query("SELECT value FROM settings WHERE key = 'algorithm'");
    if (setting.rows.length === 0) return undefined;
    const backends = await this.pool.query<StoredBackend>("SELECT * FROM backends ORDER BY id");
    return { backends: backends.rows, algorithm: setting.rows[0].value };
  }

  // Saves run one after another, so two quick changes can't overlap
  save(backends: StoredBackend[], algorithm: string): Promise<void> {
    this.saving = this.saving.then(async () => {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM backends");
        for (const b of backends) {
          await client.query("INSERT INTO backends VALUES ($1, $2, $3, $4)", [
            b.id,
            b.url,
            b.weight,
            b.enabled,
          ]);
        }
        await client.query(
          `INSERT INTO settings VALUES ('algorithm', $1)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [algorithm],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }).catch((error: Error) => this.log(`database: could not save settings: ${error.message}`));
    return this.saving;
  }

  // Events wait in memory and are written in batches, never during a request
  addEvent(message: string): void {
    this.queue.push({ at: new Date(), category: categorise(message), message });
    if (this.queue.length > 1000) this.queue.shift();
  }

  // Call every few seconds with the running totals
  async flush(totals: Totals): Promise<void> {
    const events = this.queue.splice(0);
    const requests = totals.total - this.previous.total;
    const failed = totals.failed - this.previous.failed;
    const rateLimited = totals.rateLimited - this.previous.rateLimited;
    try {
      if (events.length > 0) {
        await this.pool.query(
          `INSERT INTO events (at, category, message)
           SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[])`,
          [events.map((e) => e.at), events.map((e) => e.category), events.map((e) => e.message)],
        );
        events.length = 0;
      }
      if (requests > 0) {
        await this.pool.query(
          `INSERT INTO traffic_stats (requests, failed, rate_limited, p95_ms, p99_ms)
           VALUES ($1, $2, $3, $4, $5)`,
          [requests, failed, rateLimited, totals.p95, totals.p99],
        );
        this.previous = { total: totals.total, failed: totals.failed, rateLimited: totals.rateLimited };
      }
    } catch (error) {
      this.queue.unshift(...events); // try these again next time
      this.log(`database: could not write history: ${(error as Error).message}`);
    }
  }

  async recentEvents(limit: number): Promise<Event[]> {
    const result = await this.pool.query<Event>(
      "SELECT at, category, message FROM events ORDER BY at DESC, id DESC LIMIT $1",
      [limit],
    );
    return result.rows;
  }

  async close(): Promise<void> {
    await this.saving;
    await this.pool.end();
  }
}