import type { FormEvent, ReactNode } from "react";
import { Outlet } from "react-router";
import { LogoMark } from "../../components/ui/icons";
import { Photo } from "../../components/ui/Photo";
import { IMAGES } from "../../lib/images";

/** Frosted warm glass: translucent warm white, moderate blur, a soft edge and shadow; text stays readable. */
const CARD =
  "rounded-2xl border border-white/50 bg-[#fffaf3]/75 text-charcoal shadow-[0_18px_45px_-15px_rgba(0,0,0,0.4)] ring-1 ring-black/5 backdrop-blur-md backdrop-saturate-150";

/**
 * The sign-in / sign-up frame (photo, brand top-left, card position), used as a layout ROUTE around /login and
 * /signup: it stays mounted when switching between them, so the photo is never reloaded (no black flash).
 */
export function AuthLayout() {
  return (
    <main className="relative isolate flex h-dvh flex-col overflow-hidden bg-charcoal p-4 sm:p-6">
      <Photo src={IMAGES.website.signInHero} fill tone="dark" priority className="-z-10" imgClassName="object-[72%_center]" />
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-r from-black/45 via-black/15 to-transparent" />

      <div className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <span className="text-base font-semibold tracking-tight text-white drop-shadow" aria-hidden="true">
          Aaharvatika
        </span>
      </div>

      <div className="flex flex-1 items-center justify-center py-6 lg:justify-start lg:pl-[6vw]">
        <Outlet />
      </div>
    </main>
  );
}

/**
 * The form card: one FIXED size for every auth form (shrinking only to fit short screens), so switching never
 * moves or resizes it. Content is top-aligned; anything taller (errors) scrolls inside the card.
 */
export function AuthShell({ onSubmit, children }: { onSubmit: (event: FormEvent) => void; children: ReactNode }) {
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className={`${CARD} h-[min(30rem,calc(100dvh-9rem))] w-full max-w-sm space-y-4 overflow-y-auto p-6 sm:p-8`}
    >
      {children}
    </form>
  );
}
