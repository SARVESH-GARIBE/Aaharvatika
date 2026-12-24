import type { AnalyticsBucket } from "@aaharvatika/shared";
import { useId, useState } from "react";

/**
 * A compact column chart over analytics buckets, in plain HTML so it stays responsive and accessible.
 * - Columns ≤ 24px, 4px rounded data end, square at the zero baseline; a 2px gap between grouped columns.
 * - Recessive hairline gridlines; text in text colours (never the series colour); a legend for 2+ series.
 * - Every bucket is a button: hover or focus shows a tooltip with every series; click selects it (drill-down).
 * - A bucket before the mess existed is hatched "no data", never drawn as zero.
 * - A table view carries every value without hovering.
 */

export interface ChartSeries {
  key: string;
  label: string;
  /** Fill colour (validated palette); text never uses it. */
  color: string;
  value: (b: AnalyticsBucket) => number;
}

interface Props {
  title: string;
  buckets: AnalyticsBucket[];
  series: ChartSeries[];
  format: (n: number) => string;
  axisFormat: (n: number) => string;
  shortLabel: (b: AnalyticsBucket) => string;
  longLabel: (b: AnalyticsBucket) => string;
  selected: string | null;
  onSelect: (key: string) => void;
  /** Plot height (Tailwind class); the default suits a small card. */
  heightClass?: string;
  /** Hide the caption line when the card already titles the chart and shows its legend. */
  hideCaption?: boolean;
}

/** 0, 1, 2, 2.5, 5 × 10^n: the smallest "clean" number ≥ v. */
export function niceCeil(v: number): number {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

const HATCH = { backgroundImage: "repeating-linear-gradient(45deg, var(--color-line) 0 1px, transparent 1px 6px)" };

export function ColumnChart({ title, buckets, series, format, axisFormat, shortLabel, longLabel, selected, onSelect, heightClass = "h-40", hideCaption = false }: Props) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const values = buckets.filter((b) => b.hasData).flatMap((b) => series.map((s) => s.value(b)));
  const top = niceCeil(Math.max(0, ...values));
  const bottom = -niceCeil(-Math.min(0, ...values));
  const span = top - bottom || 1;
  const zero = (top / span) * 100; // % from the top
  const ticks = [...new Set([top, top / 2, 0, bottom].filter((t) => t >= bottom && t <= top))];
  const step = Math.max(1, Math.ceil(buckets.length / 7));
  const active = hover === null ? null : buckets[hover];

  return (
    <figure aria-labelledby={`${id}-t`} className="space-y-2">
      <figcaption className={`${hideCaption ? "sr-only" : "flex"} flex-wrap items-center justify-between gap-2`}>
        <span id={`${id}-t`} className="text-sm font-semibold text-charcoal">
          {title}
        </span>
        {series.length > 1 ? (
          <span className="flex flex-wrap gap-3 text-xs text-slate-700">
            {series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2.5 rounded-[2px]" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </span>
        ) : null}
      </figcaption>

      <div className="relative grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-1">
        {/* Y axis and gridlines */}
        <div className={`relative ${heightClass}`} aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="absolute right-1 -translate-y-1/2 text-[0.7rem] tabular-nums text-slate-500" style={{ top: `${((top - t) / span) * 100}%` }}>
              {axisFormat(t)}
            </span>
          ))}
        </div>
        <div className={`relative ${heightClass}`} onPointerLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <span key={t} aria-hidden="true" className={`absolute inset-x-0 h-px ${t === 0 ? "bg-line-strong" : "bg-line"}`} style={{ top: `${((top - t) / span) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex">
            {buckets.map((b, i) => {
              const label = b.hasData ? `${longLabel(b)}: ${series.map((s) => `${s.label} ${format(s.value(b))}`).join(", ")}` : `${longLabel(b)}: no data (before the mess was created)`;
              return (
                <button
                  key={b.key}
                  type="button"
                  aria-label={label}
                  aria-pressed={selected === b.key}
                  disabled={!b.hasData}
                  onClick={() => onSelect(b.key)}
                  onPointerEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  className={`relative flex h-full min-w-0 flex-1 justify-center gap-[2px] px-[1px] outline-none focus-visible:bg-[#f3ece2] ${selected === b.key ? "bg-[#f3ece2]" : hover === i ? "bg-canvas" : ""} ${b.hasData ? "cursor-pointer" : "cursor-default"}`}
                  style={b.hasData ? undefined : HATCH}
                >
                  {b.hasData
                    ? series.map((s) => {
                        const v = s.value(b);
                        const h = (Math.abs(v) / span) * 100;
                        return (
                          <span key={s.key} className="relative h-full w-full max-w-5">
                            {v !== 0 ? (
                              <span
                                className={`absolute inset-x-0 ${v > 0 ? "rounded-t-[4px]" : "rounded-b-[4px]"}`}
                                style={{ background: s.color, height: `max(${h}%, 2px)`, ...(v > 0 ? { bottom: `${100 - zero}%` } : { top: `${zero}%` }) }}
                              />
                            ) : null}
                          </span>
                        );
                      })
                    : null}
                </button>
              );
            })}
          </div>
          {active && active.hasData ? (
            <div
              role="presentation"
              className="pointer-events-none absolute -top-2 z-10 min-w-36 -translate-y-full rounded-md border border-line bg-white px-3 py-2 text-xs shadow-card"
              style={{ left: `${Math.min(((hover ?? 0) + 0.5) / buckets.length, 0.75) * 100}%` }}
            >
              <p className="mb-1 text-slate-600">{longLabel(active)}</p>
              {series.map((s) => (
                <p key={s.key} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
                  <span className="font-semibold tabular-nums text-charcoal">{format(s.value(active))}</span>
                  <span className="text-slate-600">{s.label}</span>
                </p>
              ))}
            </div>
          ) : null}
        </div>
        <span />
        <div className="flex" aria-hidden="true">
          {buckets.map((b, i) => (
            <span key={b.key} className="min-w-0 flex-1 overflow-visible whitespace-nowrap pt-1 text-center text-[0.7rem] text-slate-500">
              {i % step === 0 ? shortLabel(b) : ""}
            </span>
          ))}
        </div>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-medium text-brand-700">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-auto rounded-md border border-line">
          <table className="w-full text-left text-xs">
            <thead className="bg-canvas text-slate-600">
              <tr>
                <th className="px-2 py-1.5 font-medium">Period</th>
                {series.map((s) => (
                  <th key={s.key} className="px-2 py-1.5 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {buckets.map((b) => (
                <tr key={b.key}>
                  <td className="px-2 py-1">{longLabel(b)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="px-2 py-1 text-right tabular-nums">
                      {b.hasData ? format(s.value(b)) : "No data"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
