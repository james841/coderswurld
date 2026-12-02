import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { periodLabel, periodLinks, type Period } from "@/lib/period";

/**
 * Pick the days a sales page shows: quick buttons for the usual periods
 * (today, yesterday, this week, this month, last month), earlier/later arrows
 * that step by the size of what's shown, and a month picker and a from/to
 * range for anything else. Plain links and forms: no JavaScript needed.
 */
export function PeriodPicker({
  base,
  period,
  extra,
  keep,
}: {
  base: string;
  period: Period;
  extra?: React.ReactNode;
  /** Other filters on the page to carry along when the period changes. */
  keep?: Record<string, string>;
}) {
  const links = periodLinks(period);
  const kept = Object.entries(keep ?? {}).filter(([, v]) => v);
  const keptQuery = new URLSearchParams(kept).toString();
  const href = (q: string) => {
    const all = [q, keptQuery].filter(Boolean).join("&");
    return all ? `${base}?${all}` : base;
  };
  const hidden = kept.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  return (
    <div className="card card-pad space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href={href(links.prev)}
            className="btn btn-outline btn-sm"
            aria-label="Earlier"
          >
            <ChevronLeft className="size-4" />
          </Link>
          <span className="min-w-0 text-sm font-bold text-ink-950">
            {periodLabel(period)}
          </span>
          {links.next !== null ? (
            <Link
              href={href(links.next)}
              className="btn btn-outline btn-sm"
              aria-label="Later"
            >
              <ChevronRight className="size-4" />
            </Link>
          ) : (
            <span
              aria-hidden
              className="btn btn-outline btn-sm cursor-not-allowed opacity-40"
            >
              <ChevronRight className="size-4" />
            </span>
          )}
        </div>
        {extra}
      </div>
      <div className="flex flex-wrap gap-2">
        {links.quick.map((q) => (
          <Link
            key={q.label}
            href={href(q.query)}
            aria-current={q.on ? "page" : undefined}
            className={`btn btn-sm ${q.on ? "btn-primary" : "btn-outline"}`}
          >
            {q.label}
          </Link>
        ))}
      </div>
      <details className="group border-t border-hairline pt-3">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-navy-700 hover:text-navy-900 [&::-webkit-details-marker]:hidden">
          <span className="transition group-open:rotate-90">›</span>
          Pick a month or exact dates
        </summary>
        <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3">
          <form action={base} className="flex items-end gap-2">
            {hidden}
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-600">
                Pick a month
              </span>
              <input
                type="month"
                name="month"
                defaultValue={period.from.slice(0, 7)}
                max={period.today.slice(0, 7)}
                className="input h-9 w-auto"
              />
            </label>
            <button type="submit" className="btn btn-outline btn-sm">
              Show
            </button>
          </form>
          <form action={base} className="flex flex-wrap items-end gap-2">
            {hidden}
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-600">
                From
              </span>
              <input
                type="date"
                name="from"
                defaultValue={period.from}
                max={period.today}
                className="input h-9 w-auto"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-600">
                To
              </span>
              <input
                type="date"
                name="to"
                defaultValue={period.to}
                max={period.today}
                className="input h-9 w-auto"
              />
            </label>
            <button type="submit" className="btn btn-outline btn-sm">
              Show
            </button>
          </form>
        </div>
      </details>
    </div>
  );
}
