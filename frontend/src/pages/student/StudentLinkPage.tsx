import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { LogoMark } from "../../components/ui/icons";
import { useStudentOpenLink } from "../../features/student-auth/student-auth.hooks";

/**
 * A personal dashboard link from the mess's WhatsApp: /s#<token>. The token sits in the fragment, so it is never sent to
 * a server or a referrer by the browser. It is read once, taken out of the address bar at once, and posted; the
 * server uses it up. Whatever goes wrong, the student sees the same advice: ask for a new one.
 */
export function StudentLinkPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const open = useStudentOpenLink();
  const started = useRef(false);
  const [empty, setEmpty] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = hash.replace(/^#/, "");
    void navigate("/s", { replace: true });
    if (!token) {
      setEmpty(true);
      return;
    }
    open.mutate({ token }, { onSuccess: () => void navigate("/student", { replace: true }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const failed = empty || open.isError;

  return (
    <main className="min-h-dvh bg-cream text-charcoal">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="flex items-center gap-3">
          <LogoMark className="size-10" />
          <p className="font-display text-xl font-semibold leading-tight tracking-tight text-brand-700">Aaharvatika</p>
        </header>
        <div className="mt-8 space-y-4 rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card">
          {!failed ? (
            <p role="status">Opening your dashboard…</p>
          ) : (
            <>
              <h1 className="text-xl font-semibold">This link does not work</h1>
              <Alert tone="error">It may have been used already, or it has expired. Links work once, for 24 hours.</Alert>
              <p className="text-sm text-stone-600">On WhatsApp, send <strong>LOGIN</strong> to your mess for a new one.</p>
              <Link to="/student/sign-in" className="block text-sm font-medium text-brand-700 underline-offset-4 hover:underline">Sign in with a code instead</Link>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
