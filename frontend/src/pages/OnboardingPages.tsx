import { createMessRequestSchema, MAHARASHTRA_CITIES, registerRequestSchema, verifyEmailRequestSchema, type RegistrationStartedResponse } from "@aaharvatika/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { safeReturnPath } from "./LoginPage";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { LockIcon, LogoMark, MailIcon, UndoIcon, UserIcon } from "../components/ui/icons";
import { Photo } from "../components/ui/Photo";
import { SearchableSelect } from "../components/ui/SearchableSelect";
import { backLinkClass, cardClass, glassDark, glassLight, hintClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { AUTH_BUTTON, AuthHeading, AuthShell, WithIcon } from "../features/auth/AuthShell";
import { useMe, useRegister, useResendCode, useStartRegistration, useVerifyEmail } from "../features/auth/auth.hooks";
import { getAuthConfig } from "../features/auth/auth.api";
import { PasswordInput } from "../components/ui/PasswordInput";
import { useCreateMess } from "../features/mess/mess.queries";
import { describeError } from "../lib/errors";
import { IMAGES } from "../lib/images";

function ErrorBox({ message, requestId }: { message: string; requestId?: string | undefined }) {
  return (
    <Alert tone="error">
      {message}
      {requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {requestId}</span> : null}
    </Alert>
  );
}

/**
 * Create a dashboard account (messwalas and kitchen staff). Students never sign up: they use WhatsApp.
 * A new account belongs to no mess; a messwala then creates their mess, kitchen staff are added by their messwala.
 */
export function SignupPage() {
  const me = useMe();
  const start = useStartRegistration();
  const direct = useRegister();
  /** Looking up how sign-up works (code or direct) just before submitting. */
  const [checking, setChecking] = useState(false);
  const resend = useResendCode();
  const verify = useVerifyEmail();
  const navigate = useNavigate();
  // An invitation link sends people here and expects them back, signed in.
  const returnTo = safeReturnPath((useLocation().state as { from?: unknown } | null)?.from);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Set once a code was sent: the page then asks for the code. */
  const [sent, setSent] = useState<RegistrationStartedResponse | null>(null);
  const now = useNow(sent !== null);

  if (me.data) return <Navigate to={returnTo} replace />;

  function submitDetails() {
    const parsed = registerRequestSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setChecking(true);
    // The server says whether an emailed code is needed. If it cannot be asked (an older server), the code flow is
    // used, as before. Without an email provider the server answers "no code": the account is created directly.
    getAuthConfig()
      .then((c) => c.emailVerificationRequired, () => true)
      .then((needsCode) => {
        setChecking(false);
        if (needsCode) start.mutate(parsed.data, { onSuccess: (r) => (setSent(r), setCode("")) });
        else direct.mutate(parsed.data, { onSuccess: () => void navigate(returnTo, { replace: true }) });
      });
  }

  function submitCode() {
    const parsed = verifyEmailRequestSchema.safeParse({ email: sent?.email, code });
    if (!parsed.success) return setErrors({ code: "Enter the 6-digit code" });
    setErrors({});
    verify.mutate(parsed.data, { onSuccess: () => void navigate(returnTo, { replace: true }) });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (checking || start.isPending || direct.isPending || verify.isPending) return;
    if (sent) submitCode();
    else submitDetails();
  }

  const failure = [start, direct, verify, resend].find((m) => m.isError);
  const shown = failure ? describeError(failure.error) : null;
  const wait = sent ? Math.max(0, Math.ceil((Date.parse(sent.resendAvailableAt) - now) / 1000)) : 0;

  return (
    <AuthShell onSubmit={submit}>
      {sent ? (
        <>
          <AuthHeading title="Check your email">
            We sent a 6-digit code to <strong>{sent.email}</strong>. It expires in 10 minutes.
          </AuthHeading>
          {shown ? <ErrorBox message={shown.message} requestId={shown.requestId} /> : null}
          <Field id="signup-code" label="Verification code" error={errors["code"]}>
            <input
              id="signup-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className={`${inputClass} tracking-[0.4em]`}
              aria-invalid={errors["code"] ? true : undefined}
            />
          </Field>
          <Button type="submit" variant="primary" loading={verify.isPending} className={AUTH_BUTTON}>
            Verify and create account
          </Button>
          <div className="flex items-center justify-between gap-2 text-sm">
            <button type="button" className={linkClass} onClick={() => (setSent(null), verify.reset(), resend.reset())}>
              Change details
            </button>
            <button
              type="button"
              className={`${linkClass} disabled:cursor-not-allowed disabled:opacity-60`}
              disabled={wait > 0 || resend.isPending}
              onClick={() => resend.mutate({ email: sent.email }, { onSuccess: (r) => (setSent(r), verify.reset()) })}
            >
              {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
            </button>
          </div>
        </>
      ) : (
        <>
          <AuthHeading title="Create your account">Set up your mess in a few minutes.</AuthHeading>
          {shown ? <ErrorBox message={shown.message} requestId={shown.requestId} /> : null}
          <Field id="signup-name" label="Your name" error={errors["name"]}>
            <WithIcon icon={UserIcon}>
              <input id="signup-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-invalid={errors["name"] ? true : undefined} />
            </WithIcon>
          </Field>
          <Field id="signup-email" label="Email" error={errors["email"]}>
            <WithIcon icon={MailIcon}>
              <input id="signup-email" type="email" autoComplete="username" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} aria-invalid={errors["email"] ? true : undefined} />
            </WithIcon>
          </Field>
          <Field id="signup-password" label="Password" error={errors["password"]} hint="At least 10 characters.">
            <WithIcon icon={LockIcon}>
              <PasswordInput id="signup-password" textToggle autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={errors["password"] ? true : undefined} />
            </WithIcon>
          </Field>
          <Button type="submit" variant="primary" loading={checking || start.isPending || direct.isPending} className={AUTH_BUTTON}>
            Create account
          </Button>
          <p className="text-center text-[0.9375rem] text-stone-600">
            Already have an account?{" "}
            <Link to="/login" className={`${linkClass} font-semibold`}>
              Sign in
            </Link>
          </p>
        </>
      )}
    </AuthShell>
  );
}

/** The current time, ticking every second while `active` (for the resend countdown). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string | undefined; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {children}
      {hint && !error ? <p className={hintClass}>{hint}</p> : null}
      {error ? <p className="mt-1.5 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}

/**
 * A new messwala creates their mess. It is ACTIVE at once (no approval step): setup, students and meal operations
 * are all available straight away.
 */
export function NewMessPage() {
  const create = useCreateMess();
  const navigate = useNavigate();
  const me = useMe();
  const managesAMess = me.data?.memberships.some((m) => m.role === "MESSWALA") ?? false;
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cityError, setCityError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    const parsed = createMessRequestSchema.safeParse({ name, city: city || undefined });
    const nameIssue = parsed.success ? null : (parsed.error.issues.find((i) => i.path[0] === "name")?.message ?? null);
    const cityIssue = city === "" ? "Choose the city" : parsed.success ? null : (parsed.error.issues.find((i) => i.path[0] === "city")?.message ?? null);
    setError(nameIssue);
    setCityError(cityIssue);
    if (!parsed.success || cityIssue) return;
    create.mutate(parsed.data, { onSuccess: (mess) => void navigate(`/m/${encodeURIComponent(mess.id)}/setup`, { replace: true }) });
  }
  const failure = create.isError ? describeError(create.error) : null;

  return (
    <main className="mx-auto max-w-lg space-y-5 p-6 sm:py-12">
      <div className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <span className="text-base font-semibold">Aaharvatika</span>
      </div>
      <form onSubmit={submit} noValidate className={`${cardClass} space-y-4 p-6`}>
        <div>
          <h1 className="text-xl font-semibold sm:text-2xl">Create your mess</h1>
        </div>
        {failure ? <ErrorBox message={failure.message} requestId={failure.requestId} /> : null}
        <Field id="mess-name" label="Mess name" error={error ?? undefined}>
          <input id="mess-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-invalid={error ? true : undefined} />
        </Field>
        <Field id="mess-city" label="City" error={cityError ?? undefined}>
          <SearchableSelect id="mess-city" value={city} onChange={(c) => (setCity(c), setCityError(null))} options={MAHARASHTRA_CITIES} placeholder="Choose a city" invalid={Boolean(cityError)} />
        </Field>
        <Button type="submit" variant="primary" loading={create.isPending} className="w-full">
          Create mess
        </Button>
        {managesAMess ? (
          <div className="flex justify-center">
            <Link to="/" aria-label="Cancel" title="Cancel" className={backLinkClass}>
              <UndoIcon className="size-4" />
            </Link>
          </div>
        ) : null}
      </form>
    </main>
  );
}
