"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { backHref, notePage, subscribeTrail } from "@/lib/backTrail";

/**
 * Notes each back-office page as it is shown (see lib/backTrail.ts). Rendered
 * once, in the back-office layout.
 */
export function PageTrail() {
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search.toString();
  useEffect(() => {
    notePage(qs ? `${pathname}?${qs}` : pathname);
  }, [pathname, qs]);
  return null;
}

/**
 * "Back" that returns to the list this page was opened from, with its period,
 * filters and page kept. `from` lists the pages it may go back to ("/sales",
 * "/sales/cashier/*"); `fallback` is used when none was visited in this tab.
 */
export function BackLink({
  from,
  fallback,
  children,
  className = "mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-ink-500 transition-colors hover:text-ink-900",
}: {
  from: string[];
  fallback: string;
  children: React.ReactNode;
  className?: string;
}) {
  const pathname = usePathname();
  const href = useSyncExternalStore(
    subscribeTrail,
    () => backHref(pathname, from, fallback),
    () => fallback,
  );
  return (
    <Link href={href} className={className}>
      <ArrowLeft className="size-4" />
      {children}
    </Link>
  );
}
