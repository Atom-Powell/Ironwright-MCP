/**
 * Failed key attempts per caller, in a fixed window, with a bound on how many
 * callers it tracks. Adapted from RepoWorker-MCP's request limiter, which
 * counts every request; this one counts failures only, for the reason in
 * inboundAuthMiddleware.
 */
export class FailureWindow {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly maxFailures: number,
    private readonly now: () => number = Date.now,
    private readonly maxCallers = 10_000,
  ) {}

  /** Seconds until the caller may fail again, or 0 while it is within its allowance. */
  retryAfterSeconds(caller: string): number {
    const t = this.now();
    const w = this.windows.get(caller);
    if (w === undefined || t - w.start >= this.windowMs || w.count < this.maxFailures) return 0;
    return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
  }

  record(caller: string): void {
    const t = this.now();
    const w = this.windows.get(caller);
    if (w !== undefined && t - w.start < this.windowMs) {
      w.count++;
      return;
    }
    if (w === undefined && this.windows.size >= this.maxCallers) this.sweep(t);
    this.windows.set(caller, { start: t, count: 1 });
  }

  size(): number {
    return this.windows.size;
  }

  private sweep(t: number): void {
    for (const [caller, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(caller);
    // Still full of live windows: drop the oldest rather than grow without bound.
    while (this.windows.size >= this.maxCallers) {
      const first = this.windows.keys().next();
      if (first.done === true) break;
      this.windows.delete(first.value);
    }
  }
}
