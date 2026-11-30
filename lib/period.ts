/**
 * Which stretch of days a sales page shows, read from the address:
 *   ?date=2026-11-03            one day
 *   ?month=2026-10              a whole month
 *   ?from=2026-10-01&to=...     any range
 * Nothing given means today. Keys are shop-local calendar days ("YYYY-MM-DD").
 */
export interface Period {
  from: string;
  to: string;
  singleDay: boolean;
  /** A whole calendar month (or this month so far). */
  wholeMonth: boolean;
  today: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

export function addDays(key: string, delta: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

/** First and last day of the month `key` (YYYY-MM-DD or YYYY-MM) falls in. */
export function monthOf(key: string): { from: string; to: string } {
  const [y, m] = key.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

/** Monday of the week `key` falls in. */
export function weekStart(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return addDays(key, -((dow + 6) % 7));
}

function daysApart(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function parsePeriod(query: Record<string, string | string[] | undefined>, today: string): Period {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  let from = today;
  let to = today;
  if (MONTH.test(str(query.month))) {
    ({ from, to } = monthOf(str(query.month)));
  } else if (DAY.test(str(query.from)) || DAY.test(str(query.to))) {
    from = DAY.test(str(query.from)) ? str(query.from) : str(query.to);
    to = DAY.test(str(query.to)) ? str(query.to) : from;
    if (to < from) [from, to] = [to, from];
  } else if (DAY.test(str(query.date))) {
    from = to = str(query.date);
  }
  if (to > today) to = today;
  if (from > to) from = to;
  const m = monthOf(from);
  const wholeMonth = from === m.from && (to === m.to || (to === today && today.slice(0, 7) === from.slice(0, 7))) && from !== to;
  return { from, to, singleDay: from === to, wholeMonth, today };
}

/** Noon UTC on a day key: a safe anchor for dayRange in any zone. */
export function anchorOf(key: string): Date {
  return new Date(`${key}T12:00:00.000Z`);
}

function fmt(key: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-NG", { timeZone: "UTC", ...opts }).format(anchorOf(key));
}

export function periodLabel(p: Period): string {
  if (p.singleDay) {
    if (p.from === p.today) return "Today";
    if (p.from === addDays(p.today, -1)) return "Yesterday";
    return fmt(p.from, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  if (p.wholeMonth) {
    const name = fmt(p.from, { month: "long", year: "numeric" });
    return p.to === p.today && p.to !== monthOf(p.from).to ? `${name} (so far)` : name;
  }
  return `${fmt(p.from, { day: "numeric", month: "short" })} to ${fmt(p.to, { day: "numeric", month: "short", year: "numeric" })}`;
}

export interface PeriodLinks {
  quick: { label: string; query: string; on: boolean }[];
  prev: string;
  next: string | null;
}

/** Query strings (without "?") for the quick buttons and for earlier/later. */
export function periodLinks(p: Period): PeriodLinks {
  const { today, from, to } = p;
  const thisMonth = monthOf(today);
  const lastMonth = monthOf(addDays(thisMonth.from, -1));
  const quick = [
    { label: "Today", query: "", on: p.singleDay && from === today },
    { label: "Yesterday", query: `date=${addDays(today, -1)}`, on: p.singleDay && from === addDays(today, -1) },
    { label: "This week", query: `from=${weekStart(today)}&to=${today}`, on: !p.singleDay && from === weekStart(today) && to === today },
    { label: "Last 7 days", query: `from=${addDays(today, -6)}&to=${today}`, on: from === addDays(today, -6) && to === today },
    { label: "This month", query: `month=${today.slice(0, 7)}`, on: !p.singleDay && from === thisMonth.from && to === today },
    { label: "Last month", query: `month=${lastMonth.from.slice(0, 7)}`, on: from === lastMonth.from && to === lastMonth.to },
  ];
  // Earlier/later move by the size of what's shown: a day, a month, or the range.
  const span = daysApart(from, to) + 1;
  const prev = p.wholeMonth
    ? `month=${addDays(from, -1).slice(0, 7)}`
    : p.singleDay
      ? `date=${addDays(from, -1)}`
      : `from=${addDays(from, -span)}&to=${addDays(from, -1)}`;
  const next =
    to >= today
      ? null
      : p.wholeMonth
        ? `month=${addDays(monthOf(from).to, 1).slice(0, 7)}`
        : p.singleDay
          ? `date=${addDays(from, 1)}`
          : `from=${addDays(to, 1)}&to=${addDays(to, span)}`;
  return { quick, prev, next };
}
