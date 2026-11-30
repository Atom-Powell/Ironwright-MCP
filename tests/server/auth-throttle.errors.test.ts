import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { inboundAuthMiddleware } from "../../src/server/auth.js";
import { FailureWindow } from "../../src/server/failure-window.js";

const KEY = "test-key-0123456789abcdef";

function app(window: FailureWindow): express.Express {
  const served = express();
  served.use(inboundAuthMiddleware({ mode: "apikey", key: KEY, header: "x-api-key" }, { failures: window }));
  served.post("/mcp", (_req, res) => {
    res.status(200).json({ ok: true });
  });
  return served;
}

describe("throttling failed key attempts", () => {
  it("answers 429 with Retry-After once a caller passes the failure allowance", async () => {
    const served = app(new FailureWindow(60_000, 3, () => 1_000));

    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789")).status).toBe(401);
    }
    const throttled = await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789");

    expect(throttled.status).toBe(429);
    expect(throttled.headers["retry-after"]).toBe("60");
    expect(throttled.body).toEqual({ jsonrpc: "2.0", error: { code: -32001, message: "Too many failed attempts. Retry later." }, id: null });
  });

  // Behind a tunnel every caller arrives from the same loopback address, so a flood of wrong
  // keys and the real agent share one bucket. Only failures are counted, and a correct key is
  // checked first, so a flood can never lock the real agent out.
  it("still accepts the correct key while wrong keys are throttled", async () => {
    const served = app(new FailureWindow(60_000, 1, () => 1_000));
    await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789");
    expect((await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789")).status).toBe(429);

    expect((await request(served).post("/mcp").set("x-api-key", KEY)).status).toBe(200);
  });

  it("logs the moment throttling starts once, not on every refused attempt", async () => {
    const served = app(new FailureWindow(60_000, 2, () => 1_000));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (let attempt = 0; attempt < 5; attempt++) await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789");

      expect(logged.mock.calls.filter((call) => String(call[0]).includes("inbound key refused too often"))).toHaveLength(1);
    } finally {
      logged.mockRestore();
    }
  });

  it("allows failures again once the window has passed", async () => {
    let now = 1_000;
    const served = app(new FailureWindow(60_000, 1, () => now));
    await request(served).post("/mcp").set("x-api-key", "wrong-key-0123456789");
    expect((await request(served).post("/mcp")).status).toBe(429);

    now += 60_000;

    expect((await request(served).post("/mcp")).status).toBe(401);
  });
});

describe("FailureWindow", () => {
  it("rounds the wait up to a whole second and never answers zero while blocked", () => {
    let now = 0;
    const window = new FailureWindow(60_000, 1, () => now);
    window.record("a");
    window.record("a");
    now = 59_999;

    expect(window.retryAfterSeconds("a")).toBe(1);
  });

  it("keeps each caller's count separate", () => {
    const window = new FailureWindow(60_000, 1, () => 0);
    window.record("a");
    window.record("a");

    expect(window.retryAfterSeconds("a")).toBeGreaterThan(0);
    expect(window.retryAfterSeconds("b")).toBe(0);
  });

  it("bounds how many callers it tracks", () => {
    const window = new FailureWindow(60_000, 1, () => 0, 3);
    for (const caller of ["a", "b", "c", "d", "e"]) window.record(caller);

    expect(window.size()).toBeLessThanOrEqual(3);
  });
});
