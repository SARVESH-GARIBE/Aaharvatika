import { STUDENT_ACCESS } from "@aaharvatika/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useExchangeStudentLink } from "../../features/student-access/student-access.queries";

/**
 * Where the personal link on a student's WhatsApp message lands (`/s#dl_…`). The token lives in the URL FRAGMENT, which
 * browsers never send to a server, a proxy log or a Referer header. This page reads it, removes it from the address bar
 * at once (so it stays out of history, screenshots and shared screens), and exchanges it ONCE for a session. Nothing is
 * shown about the student before that succeeds, and every failure reads the same.
 */
export function StudentLinkPage() {
  const navigate = useNavigate();
  const exchange = useExchangeStudentLink();
  const started = useRef(false);
  const [badLink, setBadLink] = useState(false);

  useEffect(() => {
    if (started.current) return; // React may run effects twice in development: the link must be used once
    started.current = true;
    const token = window.location.hash.replace(/^#/, "");
    // Gone from the address bar before anything else happens.
    window.history.replaceState(null, "", window.location.pathname);
    if (!STUDENT_ACCESS.linkPattern.test(token)) return setBadLink(true);
    exchange.mutate(token, { onSuccess: () => navigate("/student", { replace: true }) });
  }, [exchange, navigate]);

  const failed = exchange.isError || badLink;
  return (
    <main className="mx-auto min-h-screen max-w-md space-y-6 px-4 py-6">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <h1 className="text-xl font-semibold text-charcoal">Aaharvatika</h1>
      </header>
      {failed ? (
        <Alert tone="info" title="This link cannot be used">
          It may have been used already, or it has expired. Ask your mess to send you a new one, or scan the Kitchen QR at the mess.
        </Alert>
      ) : (
        <ListSkeleton label="Opening your dashboard…" rows={2} />
      )}
    </main>
  );
}
