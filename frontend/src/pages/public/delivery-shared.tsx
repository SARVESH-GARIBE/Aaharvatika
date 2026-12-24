import { useEffect, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** A private link must not be indexed, and nothing here loads from another site. */
export function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    const referrer = document.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    document.head.appendChild(referrer);
    return () => {
      meta.remove();
      referrer.remove();
    };
  }, []);
}

export function StudentShell({ eyebrow, title, children }: { eyebrow: string; title: ReactNode; children: ReactNode }) {
  useNoIndex();
  return (
    // The whole page is the dashboard's cream, not only the column, so a wide screen has no grey margins.
    <div className="min-h-dvh bg-cream">
      <main className="mx-auto max-w-lg space-y-5 px-4 py-6 sm:py-10">
        <header className="flex items-center gap-3">
          <LogoMark className="size-9" />
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold uppercase tracking-wider text-brand-700">{eyebrow}</p>
            <h1 className="truncate text-xl font-semibold text-charcoal">{title}</h1>
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}

const DEAD: Record<number, { title: string; body: string }> = {
  404: { title: "This link is not valid", body: "It may be mistyped, or your mess may have withdrawn it. Ask your mess for a new link." },
  410: { title: "This link has expired", body: "Links stop working after a while to keep your details safe. Ask your mess for a new one." },
  429: { title: "Too many tries", body: "Please wait a few minutes and open the link again." },
};

/** What each way a link can fail tells the student. A passing failure (network, server) offers a retry instead. */
export function LinkProblem({ error, retry }: { error: unknown; retry: () => void }) {
  const dead = error instanceof ApiError ? DEAD[error.status] : undefined;
  if (dead) {
    return (
      <Alert tone={error instanceof ApiError && error.status === 429 ? "warning" : "info"} title={dead.title}>
        {dead.body}
      </Alert>
    );
  }
  return (
    <div className="space-y-3">
      <Alert tone="error" title="Could not load this page">
        {describeError(error).message}
      </Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}
