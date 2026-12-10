import type { AnalyticsBucket, AnalyticsGranularity } from "@aaharvatika/shared";

/** Formatting only: every figure is the server's. */

const DAY = { timeZone: "UTC", day: "numeric", month: "short" } as const;
const fmt = (date: string, o: Intl.DateTimeFormatOptions) => new Date(`${date.length === 7 ? `${date}-01` : date}T00:00:00Z`).toLocaleDateString("en-IN", o);

/** Axis amounts in rupees, Indian style: ₹950, ₹12.5K, ₹3.2L, ₹1.1Cr. */
export function compactRupees(paise: number): string {
  const r = paise / 100;
  const a = Math.abs(r);
  const sign = r < 0 ? "−" : "";
  const one = (n: number) => String(Math.round(n * 10) / 10);
  if (a >= 1e7) return `${sign}₹${one(a / 1e7)}Cr`;
  if (a >= 1e5) return `${sign}₹${one(a / 1e5)}L`;
  if (a >= 1e3) return `${sign}₹${one(a / 1e3)}K`;
  return `${sign}₹${Math.round(a)}`;
}

export const countText = (n: number) => n.toLocaleString("en-IN");

/** "+12.5%", "−4%", "0%"; null stays null (nothing comparable). */
export function growthText(pct: number | null): string | null {
  if (pct === null) return null;
  return pct > 0 ? `+${pct}%` : pct < 0 ? `−${Math.abs(pct)}%` : "0%";
}

export function shortBucketLabel(b: AnalyticsBucket, g: AnalyticsGranularity): string {
  return g === "month" ? fmt(b.key, { timeZone: "UTC", month: "short" }) : fmt(b.from, DAY);
}

export function longBucketLabel(b: AnalyticsBucket, g: AnalyticsGranularity): string {
  if (g === "day") return fmt(b.from, { ...DAY, weekday: "short", year: "numeric" });
  if (g === "month") return `${fmt(b.key, { timeZone: "UTC", month: "long", year: "numeric" })}${b.from.slice(8) !== "01" || b.to !== monthEnd(b.key) ? ` (${fmt(b.from, DAY)} – ${fmt(b.to, DAY)})` : ""}`;
  return b.from === b.to ? fmt(b.from, { ...DAY, year: "numeric" }) : `${fmt(b.from, DAY)} – ${fmt(b.to, { ...DAY, year: "numeric" })}`;
}

export function rangeText(from: string, to: string): string {
  return from === to ? fmt(from, { ...DAY, year: "numeric" }) : `${fmt(from, DAY)} – ${fmt(to, { ...DAY, year: "numeric" })}`;
}

function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** YYYY-MM-DD plus `days` (calendar arithmetic on the mess's dates). */
export function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
