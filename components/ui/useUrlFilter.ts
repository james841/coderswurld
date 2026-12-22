"use client";

import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * A list filter (search box, a dropdown, a tick box) kept in the page address
 * as well as on screen: /sales?month=2026-11&q=milo&cashier=Amaka.
 *
 * So opening a sale and coming Back (the page's Back link or the browser's)
 * shows the list exactly as it was, not reset. Other keys in the address,
 * such as the period, are left as they are. The default value is left out of
 * the address to keep it short.
 */
export function useUrlFilter(key: string, fallback: string): [string, (value: string) => void] {
  const params = useSearchParams();
  const [value, setValue] = useState(() => params.get(key) ?? fallback);

  const set = useCallback(
    (next: string) => {
      setValue(next);
      try {
        const url = new URL(window.location.href);
        if (next === fallback || next === "") url.searchParams.delete(key);
        else url.searchParams.set(key, next);
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      } catch {
        /* the filter still works on screen */
      }
    },
    [key, fallback],
  );

  return [value, set];
}
