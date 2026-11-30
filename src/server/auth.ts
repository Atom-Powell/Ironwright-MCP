import { createHash, timingSafeEqual } from "node:crypto";
import type express from "express";
import { FailureWindow } from "./failure-window.js";

/**
 * The server's own front door. It exists because the product is self-hosted
 * behind whatever ingress the customer chooses, and a tunnel terminates TLS
 * and nothing else, so nothing in front of this process can be relied on to
 * have checked a credential. Lifted from the Copilot Studio probe server,
 * which now uses this implementation rather than its own copy.
 *
 * Two modes carry the same shared key, because Copilot Studio's add-tool
 * dialog offers one or the other depending on probe A3's answer. Mode none
 * exists for loopback development only and the loader makes an operator say
 * so in the environment.
 */
export type InboundAuthMode = "apikey" | "bearer" | "none";

export interface InboundAuthConfig {
  mode: InboundAuthMode;
  key?: string;
  header: string;
}

export const MIN_INBOUND_KEY_LENGTH = 16;

function keysMatch(supplied: string, expected: string): boolean {
  // Both sides are hashed so the comparison always runs over 32 bytes. Comparing
  // the raw keys needed a length check first, and returning early on a length
  // mismatch told a caller how long the key is.
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function suppliedKey(req: express.Request, config: InboundAuthConfig): string | undefined {
  if (config.mode === "apikey") {
    const value = req.header(config.header);
    return value === undefined || value === "" ? undefined : value;
  }
  if (config.mode === "bearer") {
    const header = req.header("authorization");
    const match = header === undefined ? null : /^Bearer (.+)$/i.exec(header);
    return match?.[1];
  }
  return undefined;
}

/** Presence only, for a trace. The value of a credential is never recorded. */
export function credentialPresent(req: express.Request, config: InboundAuthConfig): boolean | null {
  return config.mode === "none" ? null : suppliedKey(req, config) !== undefined;
}

/** Twenty wrong keys a minute from one caller is far past any real misconfiguration. */
export const FAILURE_WINDOW_MS = 60_000;
export const MAX_FAILURES_PER_WINDOW = 20;

export interface InboundAuthOptions {
  /** Injected for tests; the server uses one window per process. */
  failures?: FailureWindow;
}

/**
 * Only failures are counted, and a correct key is checked before the count.
 * Behind a tunnel every caller arrives from the same loopback address, so the
 * real agent and a flood of wrong keys share one bucket; counting every request
 * would let the flood lock the agent out. A guess cannot succeed in practice
 * (the key is long and random), so the throttle's job is to make a flood cheap
 * to answer and visible in the log, not to stop a guess.
 */
export function inboundAuthMiddleware(config: InboundAuthConfig, options: InboundAuthOptions = {}): express.RequestHandler {
  if (config.mode !== "none" && (config.key === undefined || config.key.length < MIN_INBOUND_KEY_LENGTH)) {
    throw new Error(`inbound authentication needs a key of at least ${MIN_INBOUND_KEY_LENGTH} characters unless the mode is none`);
  }
  const failures = options.failures ?? new FailureWindow(FAILURE_WINDOW_MS, MAX_FAILURES_PER_WINDOW);
  return (req, res, next) => {
    if (config.mode === "none") {
      next();
      return;
    }
    const supplied = suppliedKey(req, config);
    if (supplied !== undefined && keysMatch(supplied, config.key as string)) {
      next();
      return;
    }
    const caller = req.ip ?? "unknown";
    const retryAfter = failures.retryAfterSeconds(caller);
    if (retryAfter > 0) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ jsonrpc: "2.0", error: { code: -32001, message: "Too many failed attempts. Retry later." }, id: null });
      return;
    }
    failures.record(caller);
    if (failures.retryAfterSeconds(caller) > 0) console.error(`inbound key refused too often from ${caller}; further wrong keys from it answer 429 until its window passes`);
    if (config.mode === "bearer") res.setHeader("WWW-Authenticate", "Bearer");
    res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized." }, id: null });
  };
}
