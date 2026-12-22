import { loginRequestSchema, type MembershipSummary } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { PasswordInput } from "../components/ui/PasswordInput";
import { buttonClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { AuthShell } from "../features/auth/AuthShell";
import { useLogin, useMe } from "../features/auth/auth.hooks";
import { describeError } from "../lib/errors";

/** Only same-site paths are accepted as a place to return to (never "//host" or a full URL). */
export function safeReturnPath(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : "/";
}

/**
 * Where to go once signed in. The saved path may belong to another account (or another database): a mess this user
 * is not a member of would only show "not found", so that goes to "/", which opens their own mess.
 */
function destinationFor(path: string, memberships: MembershipSummary[]): string {
  const messId = /^\/m\/([^/?#]+)/.exec(path)?.[1];
  return messId && !memberships.some((m) => m.messId === messId) ? "/" : path;
}

export function LoginPage() {
  const me = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = safeReturnPath((location.state as { from?: unknown } | null)?.from);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  if (me.data) return <Navigate to={destinationFor(returnTo, me.data.memberships)} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (login.isPending) return;
    setFormError(null);
    const parsed = loginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFormError("Enter your email address and password.");
      return;
    }
    login.mutate(parsed.data, { onSuccess: (signedIn) => void navigate(destinationFor(returnTo, signedIn.memberships), { replace: true }) });
  }

  const failure = login.isError ? describeError(login.error) : null;

  return (
    <AuthShell onSubmit={submit}>
      <div>
        <h1 className="text-xl font-semibold sm:text-2xl">Welcome back</h1>
        <p className="mt-1 text-sm text-slate-700">Sign in to continue to your workspace.</p>
      </div>

      {formError || failure ? (
        <Alert tone="error">
          {formError ?? failure?.message}
          {failure?.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
        </Alert>
      ) : null}

      <div>
        <label htmlFor="email" className={labelClass}>
          Email
        </label>
        <input id="email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} className={inputClass} />
      </div>
      <div>
        <label htmlFor="password" className={labelClass}>
          Password
        </label>
        <PasswordInput id="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      <Button type="submit" variant="primary" loading={login.isPending} className="w-full">
        Sign in
      </Button>
      <p className="text-sm text-slate-700">
        New to Aaharvatika?{" "}
        <Link to="/signup" className={linkClass}>
          Create an account
        </Link>
      </p>
      <Link to="/demo" className={`${buttonClass("secondary")} w-full`}>
        Try Demo
      </Link>
    </AuthShell>
  );
}
