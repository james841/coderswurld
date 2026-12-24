import Link from "next/link";

import {
  BRAND_ORANGE,
  LOCKUP_FULL_WIDTH,
  LOCKUP_NAME_WIDTH,
  MARK_FULL,
  MARK_SMALL,
  WORDMARK_DESCRIPTOR,
  WORDMARK_NAME,
} from "@/components/brandPaths";

/**
 * The full logo: the mark, "coderswurld" and a lighter "inventory", drawn as
 * one picture from the exact outlines in brandPaths (no font needed, so it
 * looks the same everywhere). Navy on light pages; white with `inverted`,
 * and white by itself in the app's dark mode.
 */
export function Logo({
  href = "/",
  size = "md",
  inverted = false,
  descriptor,
}: {
  href?: string | null;
  size?: "sm" | "md" | "lg";
  /** Use on dark backgrounds: white instead of navy. */
  inverted?: boolean;
  /** Show "inventory" after the name. Default: yes, except at "sm", where it
   * would come out about 9px tall, too small to read. */
  descriptor?: boolean;
}) {
  // Height of the mark; the name scales with it.
  const height = size === "lg" ? 38 : size === "sm" ? 26 : 30;
  const mark = height < 40 ? MARK_SMALL : MARK_FULL;
  const withDescriptor = descriptor ?? size !== "sm";
  const width = withDescriptor ? LOCKUP_FULL_WIDTH : LOCKUP_NAME_WIDTH;

  const svg = (
    <svg
      viewBox={`0 0 ${width.toFixed(1)} 64`}
      height={height}
      width={Math.round((height * width) / 64)}
      className={`shrink-0 ${inverted ? "text-white" : "brand-ink"}`}
      role={href ? undefined : "img"}
      aria-label={href ? undefined : "Coderswurld Inventory"}
      aria-hidden={href ? true : undefined}
      focusable="false"
    >
      <path d={mark.ink} fill="currentColor" />
      <path d={mark.accent} fill={BRAND_ORANGE} />
      <path d={WORDMARK_NAME} fill="currentColor" />
      {withDescriptor && <path d={WORDMARK_DESCRIPTOR} fill="currentColor" fillOpacity={0.62} />}
    </svg>
  );

  if (!href) return svg;
  return (
    <Link href={href} className="inline-flex shrink-0" aria-label="Coderswurld Inventory home">
      {svg}
    </Link>
  );
}
