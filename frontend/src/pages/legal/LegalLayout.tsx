import type { ReactNode } from "react";
import { Link } from "react-router";
import { LogoMark } from "../../components/ui/icons";
import { COMPANY } from "../../lib/company";

const LINKS = [
  { to: "/privacy", label: "Privacy Policy" },
  { to: "/terms", label: "Terms of Service" },
  { to: "/data-deletion", label: "Data deletion" },
] as const;

/** The frame of the public policy pages: no sign-in needed, light ivory, the same terracotta as the app. */
export function LegalLayout({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-cream text-charcoal">
      <header className="border-b border-[#efe6da] bg-white/70">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-5 py-4">
          <Link to="/" className="flex items-center gap-3" aria-label="AaharVatika home">
            <LogoMark className="size-9" />
            <span className="font-display text-lg font-semibold text-brand-700">Aaharvatika</span>
          </Link>
          <nav aria-label="Policies" className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {LINKS.map((l) => (
              <Link key={l.to} to={l.to} className="font-medium text-brand-700 underline-offset-4 hover:underline">
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-5 py-8 sm:py-12">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{title}</h1>
        {intro ? <p className="mt-3 text-base text-stone-700">{intro}</p> : null}
        <div className="mt-8 space-y-8 text-[0.95rem] leading-relaxed text-stone-800">{children}</div>
      </main>

      <footer className="border-t border-[#efe6da] bg-white/70">
        <div className="mx-auto max-w-3xl space-y-1 px-5 py-6 text-xs text-stone-600">
          <p className="font-medium text-stone-700">{COMPANY.legalName}</p>
          <p>{COMPANY.registeredAddress}</p>
          <p>
            <a className="underline underline-offset-2" href={`mailto:${COMPANY.contactEmail}`}>
              {COMPANY.contactEmail}
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-xl font-semibold text-charcoal">{title}</h2>
      {children}
    </section>
  );
}

export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

/** Contact details: only what the company has confirmed. */
export function ContactBlock({ purpose }: { purpose: string }) {
  return (
    <address className="rounded-xl border border-[#efe6da] bg-white p-4 not-italic">
      <p className="font-medium">{COMPANY.legalName}</p>
      <p>{COMPANY.registeredAddress}</p>
      <p className="mt-2">
        {purpose}:{" "}
        <a className="font-medium text-brand-700 underline underline-offset-2" href={`mailto:${COMPANY.contactEmail}`}>
          {COMPANY.contactEmail}
        </a>
      </p>
    </address>
  );
}
