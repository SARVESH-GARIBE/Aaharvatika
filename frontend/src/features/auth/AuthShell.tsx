import type { FormEvent, ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { LogoMark } from "../../components/ui/icons";
import { IMAGES } from "../../lib/images";

/**
 * The sign-in / sign-up frame, used as a layout ROUTE around /login, /signup and /demo: it stays mounted when
 * switching between them, so the plate is never reloaded.
 *
 * Desktop: the form on warm cream on the left; on the right a terracotta panel whose thali overlaps onto the form
 * side. Below `lg` the form comes first, under a short terracotta band with part of the plate.
 */
export function AuthLayout() {
  return (
    <main className="flex min-h-dvh bg-cream text-charcoal">
      <div className="relative z-10 flex min-w-0 flex-1 flex-col lg:w-1/2 lg:flex-none">
        <MobileHero />

        <div className="hidden items-center gap-3 px-[5vw] pt-10 lg:flex xl:px-[7vw]">
          <LogoMark className="size-10" />
          <span className="font-display text-[1.375rem] font-semibold tracking-tight">Aaharvatika</span>
        </div>

        <div className="flex flex-1 items-start justify-center px-5 py-8 sm:px-10 sm:py-10 lg:items-center lg:justify-start lg:px-[5vw] xl:px-[7vw]">
          <Outlet />
        </div>

        <div className="space-y-1 px-5 pb-6 text-xs text-stone-600 sm:px-10 lg:px-[5vw] xl:px-[7vw]">
          <p>Students use WhatsApp, so they have nothing to install.</p>
          <p className="flex flex-wrap gap-x-4">
            <Link to="/privacy" className="underline underline-offset-2">Privacy Policy</Link>
            <Link to="/terms" className="underline underline-offset-2">Terms of Service</Link>
            <Link to="/data-deletion" className="underline underline-offset-2">Data deletion</Link>
          </p>
        </div>
      </div>

      <PlatePanel />
    </main>
  );
}

/** The thali, cut to a circle. Turns slowly; the global reduced-motion rule stops it. */
function Plate({ className = "" }: { className?: string }) {
  return (
    <div className={`rounded-full shadow-[0_50px_90px_-30px_rgba(70,25,10,0.65),0_0_0_14px_rgba(251,246,238,0.14),0_0_0_30px_rgba(251,246,238,0.07)] ${className}`}>
      <img
        src={IMAGES.website.loginThali}
        alt=""
        decoding="async"
        draggable={false}
        className="block size-full animate-plate-spin rounded-full object-cover select-none"
      />
    </div>
  );
}

/** A leaf, for the herb decorations around the plate. */
function Leaf({ className, vein = true, fill = "var(--color-leaf)" }: { className: string; vein?: boolean; fill?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path d="M12 2C6 6 5 14 12 22c7-8 6-16 0-20z" fill={fill} />
      {vein ? <path d="M12 5v15" stroke="var(--color-leaf-dark)" strokeWidth="0.8" fill="none" /> : null}
    </svg>
  );
}

/** Desktop only: the terracotta panel with the plate, herbs and spices. Pure decoration, hidden from screen readers. */
function PlatePanel() {
  return (
    <aside aria-hidden="true" className="relative m-4 ml-0 hidden flex-1 rounded-[2.25rem] bg-brand-600 lg:sticky lg:top-4 lg:block lg:h-[calc(100dvh-2rem)] lg:min-h-[34rem]">
      <div className="absolute inset-0 overflow-hidden rounded-[2.25rem]">
        <div className="absolute top-1/2 -left-[24%] size-[56rem] -translate-y-1/2 rounded-full border border-white/15" />
        <div className="absolute top-1/2 -left-[12%] size-[44rem] -translate-y-1/2 rounded-full border border-dashed border-white/20" />
        <div className="absolute -top-20 -right-20 size-64 rounded-full bg-brand-700/60" />
        <Leaf className="absolute top-28 right-16 size-28 rotate-[28deg]" />
        <Leaf className="absolute top-52 right-36 size-16 -rotate-[35deg]" vein={false} fill="#557f45" />
        <Leaf className="absolute right-24 bottom-52 size-20 rotate-[150deg]" />
        <svg viewBox="0 0 140 40" className="absolute top-14 right-14 w-36">
          <g fill="#e9c46a">
            <circle cx="8" cy="20" r="4" />
            <circle cx="30" cy="12" r="3" />
            <circle cx="50" cy="26" r="3.5" />
          </g>
          <g fill="#7a8f3a">
            <ellipse cx="90" cy="18" rx="7" ry="4" transform="rotate(20 90 18)" />
            <ellipse cx="115" cy="26" rx="6" ry="3.5" transform="rotate(-25 115 26)" />
          </g>
        </svg>
      </div>

      {/* Overlaps onto the form side by ~150 px on wide screens (the approved design); less where the form is closer. */}
      <Plate className="absolute top-1/2 left-6 aspect-square w-[min(35rem,38vw)] -translate-y-1/2 xl:-left-16 2xl:-left-[9.375rem]" />

      {/* Only where it cannot run into the plate. */}
      <div className="absolute right-11 bottom-11 hidden max-w-[16.25rem] flex-col gap-3.5 text-white 2xl:flex">
        <div className="flex flex-wrap gap-2">
          {["Dal", "Sabzi", "Roti", "Rice"].map((dish) => (
            <span key={dish} className="rounded-full border border-white/30 bg-white/15 px-3 py-1.5 text-xs font-semibold">
              {dish}
            </span>
          ))}
        </div>
        <p className="font-display text-[1.875rem] leading-[1.12] font-semibold tracking-tight">Homemade meals, served with care.</p>
        <p className="text-sm leading-relaxed text-white/90">Menus, meal passes and monthly bills for your mess, all in one place.</p>
      </div>
    </aside>
  );
}

/** Phones and tablets: a short terracotta band with the brand and part of the plate, above the form. */
function MobileHero() {
  return (
    <div aria-hidden="true" className="relative h-56 shrink-0 overflow-hidden rounded-b-[2.25rem] bg-brand-600 sm:h-64 lg:hidden">
      <div className="absolute top-5 left-5 flex items-center gap-2.5 sm:left-10">
        <LogoMark className="size-9 rounded-xl ring-2 ring-white/70" />
        <span className="font-display text-xl font-semibold text-white">Aaharvatika</span>
      </div>
      <Leaf className="absolute bottom-7 left-8 size-16 -rotate-[30deg]" vein={false} />
      <Plate className="absolute top-8 -right-16 size-72 sm:right-8 sm:size-80" />
    </div>
  );
}

/** The heading of every sign-in / sign-up form: a display-serif title and one line under it. */
export function AuthHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="space-y-2.5 pb-1">
      <h1 className="font-display text-4xl leading-[1.05] font-semibold sm:text-5xl">{title}</h1>
      {children ? <p className="text-base text-stone-600">{children}</p> : null}
    </div>
  );
}

/**
 * The form: no card, straight on the cream ground. Text inputs inside are taller, rounder and 16 px (no zoom on
 * phones) than elsewhere in the app; the shared input styles stay as they are.
 */
export function AuthShell({ onSubmit, children }: { onSubmit: (event: FormEvent) => void; children: ReactNode }) {
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="w-full max-w-[26rem] space-y-5 [&_input:not([type=checkbox])]:min-h-13 [&_input:not([type=checkbox])]:rounded-2xl [&_input:not([type=checkbox])]:border-[#e0d6c8] [&_input:not([type=checkbox])]:bg-white [&_input:not([type=checkbox])]:text-base [&_label]:font-semibold"
    >
      {children}
    </form>
  );
}

/** An input with an icon inside it, on the left (the sign-in pages). Wraps one input, or a PasswordInput. */
export function WithIcon({ icon: Icon, children }: { icon: (p: { className?: string }) => ReactNode; children: ReactNode }) {
  return (
    <div className="relative [&_input]:pl-11">
      <Icon className="pointer-events-none absolute top-1/2 left-4 z-10 size-[1.125rem] -translate-y-1/2 text-stone-500" />
      {children}
    </div>
  );
}

/** Classes for the main and secondary buttons of an auth form: larger than the app's default buttons. */
export const AUTH_BUTTON = "min-h-13 w-full text-[0.9375rem] font-semibold hover:-translate-y-0.5";
