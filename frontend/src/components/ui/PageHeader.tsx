import type { ReactNode } from "react";

/** The top of every screen: title, one line of context, and the screen's main actions. */
export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 space-y-1">
        {eyebrow ? <div className="text-xs font-semibold uppercase tracking-wider text-brand-700">{eyebrow}</div> : null}
        <h1 className="text-2xl font-semibold sm:text-[1.65rem]">{title}</h1>
        {description ? <div className="max-w-3xl text-sm text-slate-600">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
