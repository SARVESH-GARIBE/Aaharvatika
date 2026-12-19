import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { StaffRole } from "@aaharvatika/shared";
import { Link, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { linkClass } from "../../components/ui/styles";
import { getDemoAccount } from "../../features/auth/auth.api";
import { useLogin } from "../../features/auth/auth.hooks";
import { AuthShell } from "../../features/auth/AuthShell";
import { describeError } from "../../lib/errors";
import { demoHome, startDemo, stopDemo } from "../../features/demo/demo-mode";

/** Anyone can try the demo: pick who to be. No account is created and nothing is sent to the server. */
export function DemoEntryPage() {
  const client = useQueryClient();
  const navigate = useNavigate();

  // The server's read-only demo account, if the operator has switched it on.
  const account = useQuery({ queryKey: ["demo-account"], queryFn: getDemoAccount, retry: false });
  const login = useLogin();
  const demoAccount = account.data?.enabled ? account.data : null;

  function signIn(email: string, password: string) {
    stopDemo(); // a real request to the server, not the in-browser demo
    login.mutate(
      { email, password },
      { onSuccess: (me) => void navigate(me.memberships[0] ? `/m/${encodeURIComponent(me.memberships[0].messId)}/today` : "/") },
    );
  }

  function enter(role: StaffRole, to = demoHome(role)) {
    startDemo(role);
    client.clear(); // nothing loaded for a real account may appear in the demo
    void navigate(to);
  }

  return (
    <AuthShell onSubmit={(e) => e.preventDefault()}>
      <div>
        <h1 className="text-xl font-semibold sm:text-2xl">Try the demo</h1>
        <p className="mt-1 text-sm text-slate-700">A sample mess with fictional people and money. No sign-up.</p>
      </div>
      <Button variant="primary" className="w-full" onClick={() => enter("MESSWALA")}>
        Enter as Messwala
      </Button>
      <Button className="w-full" onClick={() => enter("KITCHEN_STAFF")}>
        Enter as Kitchen staff
      </Button>
      <Button className="w-full" onClick={() => enter("MESSWALA", "/demo/student")}>
        Student WhatsApp preview
      </Button>
      {demoAccount ? (
        <section aria-label="Demo Messwala account" className="space-y-2 rounded-xl border border-line bg-white p-3 text-sm">
          <h2 className="font-semibold text-charcoal">Demo Messwala account (read-only)</h2>
          <p className="text-xs text-slate-600">The real dashboard with a fictional mess on our server. You can look, not change.</p>
          <dl className="text-xs">
            <dt className="text-slate-500">Email</dt>
            <dd className="font-mono break-all">{demoAccount.email}</dd>
            <dt className="mt-1 text-slate-500">Password</dt>
            <dd className="font-mono break-all">{demoAccount.password}</dd>
          </dl>
          {login.isError ? <Alert tone="error">{describeError(login.error).message}</Alert> : null}
          <Button className="w-full" loading={login.isPending} onClick={() => signIn(demoAccount.email, demoAccount.password)}>
            Sign in to the demo account
          </Button>
        </section>
      ) : null}
      <p className="text-xs text-slate-600">Students have no app login; they use WhatsApp. Nothing real is sent or charged, and changes disappear when you reload.</p>
      <p className="text-sm text-slate-700">
        <Link to="/login" className={linkClass}>
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}
