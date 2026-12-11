import type { ReactNode } from "react";

/** The top of every screen: title, one line of context, and the screen's main actions. */
export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 space-y-0.5">
        {eyebrow ? <div className="text-xs font-medium text-slate-500">{eyebrow}</div> : null}
        <h1 className="text-xl font-semibold sm:text-2xl">{title}</h1>
        {description ? <div className="max-w-2xl text-sm text-slate-500">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
