/**
 * Where "Back" goes in the back office.
 *
 * Every page visited in this browser tab is noted here with its full address,
 * filters included (/sales?month=2026-11&q=milo). A Back link on a detail page
 * then returns to the exact list it was opened from (last month's sales, page
 * 3 of a cashier's day) instead of that list's default view.
 *
 * sessionStorage: per browser tab, gone when the tab closes.
 */

const KEY = "cw:back:trail";
const MAX = 15;

function read(): string[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const pathOf = (url: string) => url.split("?")[0].split("#")[0];

/** Note the page now on screen. A filter change on the same page updates its entry. */
export function notePage(url: string): void {
  if (!url.startsWith("/")) return;
  try {
    const list = read();
    const last = list[list.length - 1];
    if (last && pathOf(last) === pathOf(url)) list[list.length - 1] = url;
    else list.push(url);
    sessionStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    notify();
  } catch {
    /* private mode or storage full: Back links use their plain address */
  }
}

/**
 * Does a page address fit one of these patterns? "/sales" is that page only;
 * "/sales/cashier/*" is anything under it.
 */
function fits(path: string, patterns: string[]): boolean {
  return patterns.some((p) => (p.endsWith("/*") ? path.startsWith(p.slice(0, -1)) : path === p));
}

/**
 * The most recent page visited that fits `from`, skipping the page on screen
 * now. Falls back to `fallback` when there is none.
 */
export function backHref(current: string, from: string[], fallback: string): string {
  const here = pathOf(current);
  const list = read();
  for (let i = list.length - 1; i >= 0; i--) {
    const path = pathOf(list[i]);
    if (path === here) continue;
    if (fits(path, from)) return list[i];
  }
  return fallback;
}

// A tiny subscription so Back links update if the trail changes.
const listeners = new Set<() => void>();
function notify() {
  for (const l of listeners) l();
}
export function subscribeTrail(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
