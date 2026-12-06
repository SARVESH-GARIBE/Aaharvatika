import type { ReactNode } from "react";

export type BadgeTone = "brand" | "success" | "warning" | "danger" | "neutral" | "dark" | "info";

const TONES: Record<BadgeTone, string> = {
  brand: "bg-brand-50 text-brand-800 ring-brand-100",
  success: "bg-success-50 text-success-800 ring-success-100",
  warning: "bg-warning-50 text-warning-900 ring-warning-100",
  danger: "bg-red-50 text-red-800 ring-red-100",
  neutral: "bg-slate-100 text-slate-700 ring-slate-200/60",
  dark: "bg-charcoal text-white ring-charcoal",
  info: "bg-white text-slate-700 ring-line-strong",
};

/** A pill-shaped status label. */
export function Badge({ tone = "neutral", children, className = "" }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]} ${className}`}>{children}</span>;
}
