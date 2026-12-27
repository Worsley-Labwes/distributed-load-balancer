import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/backends/app.js";

describe("backend server", () => {
  it("reports its identity", async () => {
    const res = await request(createApp("test-server")).get("/api/server-info");

    expect(res.status).toBe(200);
    expect(res.body.serverId).toBe("test-server");
    expect(res.headers["x-server-id"]).toBe("test-server");
  });

  it("does not count health checks as traffic", async () => {
    const app = createApp("test-server");
    await request(app).get("/health");
    const res = await request(app).get("/api/server-info");

    expect(res.body.requestsHandled).toBe(1);
  });
});
