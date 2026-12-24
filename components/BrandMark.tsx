import { BRAND_NAVY, BRAND_ORANGE, MARK_FULL, MARK_SMALL } from "@/components/brandPaths";

/**
 * The Coderswurld mark: a striped C (the shelves of a shop) holding a barcode
 * in its opening; together they close a circle. The orange shelf is the line
 * that is selling.
 *
 * - Below 40px the bolder drawing is used (two thick bars, wider gaps), since
 *   the full barcode blurs at small sizes. `simple` forces it.
 * - The mark follows the text colour, so it is navy on light pages and turns
 *   white wherever the text is white (dark headers, dark mode). The orange
 *   shelf always stays orange.
 * - `tile` draws the app icon instead: a navy rounded square with the mark in
 *   white, for places that need a solid badge.
 */
export function BrandMark({
  size = 28,
  simple,
  tile = false,
  ring = false,
  inverted = false,
  className = "",
}: {
  size?: number;
  /** Force the bolder small drawing. Default: automatic below 40px. */
  simple?: boolean;
  /** Draw as the app icon: navy rounded square, white mark. */
  tile?: boolean;
  /** With `tile`: thin light outline so the tile still reads on a dark page. */
  ring?: boolean;
  /** White mark, for dark headers. (Dark mode turns it white by itself.) */
  inverted?: boolean;
  className?: string;
}) {
  const shapes = simple ?? size < 40 ? MARK_SMALL : MARK_FULL;

  if (tile) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" className={`shrink-0 ${className}`} aria-hidden focusable="false">
        <rect width="64" height="64" rx="15" fill={BRAND_NAVY} />
        {ring && (
          <rect x="1" y="1" width="62" height="62" rx="14" fill="none" stroke="#fff" strokeOpacity=".22" strokeWidth="2" />
        )}
        <g transform={`translate(32 32) scale(${shapes === MARK_SMALL ? 0.84 : 0.76}) translate(-32 -32)`}>
          <path d={shapes.ink} fill="#ffffff" />
          <path d={shapes.accent} fill={BRAND_ORANGE} />
        </g>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={`${inverted ? "text-white" : "brand-ink"} shrink-0 ${className}`} aria-hidden focusable="false">
      <path d={shapes.ink} fill="currentColor" />
      <path d={shapes.accent} fill={BRAND_ORANGE} />
    </svg>
  );
}
