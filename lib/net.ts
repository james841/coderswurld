/**
 * Network calls that give up quickly instead of hanging.
 *
 * In a shop the common bad case is not "no internet" but a half-dead one: the
 * computer says it is connected, nothing comes back, and the browser waits a
 * minute or more before failing. Meanwhile the stuck requests hold the
 * browser's few connections to the site (Chrome allows 6), so everything else
 * queues behind them and the whole app feels frozen.
 *
 * fetchWithTimeout cancels a request that takes too long (freeing its
 * connection). netRecentlyFailed() lets the till skip the network straight
 * away for a short while after a failure, so a run of customers isn't each
 * kept waiting for the same timeout.
 */
let lastFailAt = 0;

export class NetTimeout extends Error {
  constructor() {
    super("The connection is too slow right now.");
    this.name = "NetTimeout";
  }
}

export function markNetFailed() {
  lastFailAt = Date.now();
}

export function markNetOk() {
  lastFailAt = 0;
}

/** True when the browser says offline, or a request failed in the last `withinMs`. */
export function netRecentlyFailed(withinMs = 30_000): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  return lastFailAt > 0 && Date.now() - lastFailAt < withinMs;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> {
  const controller = new AbortController();
  const outer = init.signal;
  const onOuterAbort = () => controller.abort();
  outer?.addEventListener("abort", onOuterAbort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    markNetOk();
    return res;
  } catch (error) {
    if (outer?.aborted && !timedOut) throw error; // the caller cancelled: not a network problem
    markNetFailed();
    throw timedOut ? new NetTimeout() : error;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}
