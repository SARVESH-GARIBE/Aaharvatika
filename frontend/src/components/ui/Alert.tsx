import type { ReactNode } from "react";
import { AlertIcon, CheckIcon, InfoIcon, WarningIcon } from "./icons";

type Tone = "error" | "warning" | "success" | "info";

const TONES: Record<Tone, { box: string; icon: string }> = {
  error: { box: "border-red-200 bg-red-50 text-red-900", icon: "text-red-600" },
  warning: { box: "border-warning-200 bg-warning-50 text-warning-900", icon: "text-warning-700" },
  success: { box: "border-success-200 bg-success-50 text-success-900", icon: "text-success-600" },
  info: { box: "border-line bg-white text-charcoal shadow-card", icon: "text-slate-600" },
};

const ICONS: Record<Tone, typeof InfoIcon> = { error: AlertIcon, warning: WarningIcon, success: CheckIcon, info: InfoIcon };

/** Errors interrupt screen readers (role=alert); everything else is announced politely. */
export function Alert({ tone = "info", title, children, className = "" }: { tone?: Tone; title?: string; children?: ReactNode; className?: string }) {
  const Icon = ICONS[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex animate-fade-in gap-3 rounded-xl border px-4 py-3 text-sm ${TONES[tone].box} ${className}`}>
      <Icon className={`mt-px size-5 shrink-0 ${TONES[tone].icon}`} />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={title ? "mt-1 opacity-90" : ""}>{children}</div> : null}
      </div>
    </div>
  );
}
