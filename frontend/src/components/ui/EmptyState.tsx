import type { ReactNode } from "react";
import { ImageSurface } from "./ImageSurface";
import { glassDark } from "./styles";

/**
 * Nothing to show yet: says why, and offers the next step. With an illustration it fills the whole card
 * (decorative, behind a gradient); otherwise a small icon sits above the text. Announced politely like other status messages.
 */
export function EmptyState({ title, children, action, icon, image }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode; image?: string }) {
  if (image) {
    // Full-bleed variant: the illustration fills the card; the message floats on a frosted panel.
    return (
      <ImageSurface
        role="status"
        src={image}
        position="object-[center_65%]"
        hoverZoom
        className="flex min-h-[21rem] items-end justify-center p-3 sm:min-h-[26rem] sm:p-6"
      >
        <div className={`${glassDark} flex w-full max-w-lg flex-col items-center gap-4 px-6 py-6 text-center`}>
          <div className="space-y-1.5">
            <p className="text-xl font-semibold tracking-tight text-white">{title}</p>
            {children ? <div className="text-sm text-white/85">{children}</div> : null}
          </div>
          {action ? <div className="flex flex-wrap justify-center gap-2">{action}</div> : null}
        </div>
      </ImageSurface>
    );
  }
  return (
    <div role="status" className="flex flex-col items-center gap-4 rounded-lg border border-line bg-white px-6 py-10 text-center shadow-card sm:py-12">
      <div aria-hidden="true" className="grid size-12 place-items-center rounded-full bg-brand-50 text-brand-600">
        {icon ?? <DefaultIcon />}
      </div>
      <div className="space-y-1.5">
        <p className="text-base font-semibold text-charcoal">{title}</p>
        {children ? <div className="mx-auto max-w-md text-sm text-slate-600">{children}</div> : null}
      </div>
      {action ? <div className="flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

function DefaultIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-6">
      <path d="M4 7h16M4 12h16M4 17h10" />
    </svg>
  );
}
