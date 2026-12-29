import { describe, expect, it } from "vitest";
import { Store } from "../src/db/store.js";

// Needs a throwaway database, so it is skipped unless TEST_DATABASE_URL is set
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("database store", () => {
  it("saves settings and history, then loads them", async () => {
    const store = new Store(url!);
    await store.init();
    const backends = [{ id: "a", url: "http://127.0.0.1:3001", weight: 5, enabled: false }];

    await store.save(backends, "random");
    expect(await store.load()).toEqual({ backends, algorithm: "random" });

    store.addEvent("a is DOWN (test)");
    await store.flush({ total: 3, failed: 1, rateLimited: 0, p95: 10, p99: 20 });
    const [latest] = await store.recentEvents(1);
    expect(latest).toMatchObject({ category: "health", message: "a is DOWN (test)" });

    await store.close();
  });
});