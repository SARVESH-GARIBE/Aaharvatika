import { loginRequestSchema, type MembershipSummary } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { ArrowRightIcon, LockIcon, MailIcon } from "../components/ui/icons";
import { PasswordInput } from "../components/ui/PasswordInput";
import { buttonClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { AUTH_BUTTON, AuthHeading, AuthShell, WithIcon } from "../features/auth/AuthShell";
import { useGoogleEnabled, useGoogleLogin, useLogin, useMe } from "../features/auth/auth.hooks";
import { GoogleButton } from "../features/auth/GoogleButton";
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
  const googleOn = useGoogleEnabled().data === true;
  const googleLogin = useGoogleLogin();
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

  const failure = login.isError ? describeError(login.error) : googleLogin.isError ? describeError(googleLogin.error) : null;

  return (
    <AuthShell onSubmit={submit}>
      <AuthHeading title="Welcome Back!">Good food, better days. Sign in to continue.</AuthHeading>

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
        <WithIcon icon={MailIcon}>
          <input id="email" type="email" autoComplete="username" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} className={inputClass} />
        </WithIcon>
      </div>
      <div>
        <label htmlFor="password" className={labelClass}>
          Password
        </label>
        <WithIcon icon={LockIcon}>
          <PasswordInput id="password" textToggle autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        </WithIcon>
        <div className="mt-2 text-right text-sm">
          <Link to="/forgot-password" className={linkClass}>
            Forgot Password?
          </Link>
        </div>
      </div>
      <Button type="submit" variant="primary" loading={login.isPending} className={`${AUTH_BUTTON} shadow-[0_10px_24px_-14px_var(--color-brand-600)]`}>
        Sign In
        <ArrowRightIcon />
      </Button>
      {googleOn ? (
        <GoogleButton onCredential={(idToken) => googleLogin.mutate({ idToken }, { onSuccess: (signedIn) => void navigate(destinationFor(returnTo, signedIn.memberships), { replace: true }) })} />
      ) : null}
      <div className="flex items-center gap-3 text-sm text-stone-600" aria-hidden="true">
        <span className="h-px flex-1 bg-[#e7ddd0]" />
        or
        <span className="h-px flex-1 bg-[#e7ddd0]" />
      </div>
      <Link to="/demo" className={`${buttonClass("secondary")} ${AUTH_BUTTON} border-[#e0d6c8] bg-transparent`}>
        Try Demo
      </Link>
      <p className="text-center text-[0.9375rem] text-stone-600">
        New to Aaharvatika?{" "}
        <Link to="/signup" className={`${linkClass} font-semibold`}>
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}
