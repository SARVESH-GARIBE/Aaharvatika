import { createMessRequestSchema, registerRequestSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { LogoMark } from "../components/ui/icons";
import { Photo } from "../components/ui/Photo";
import { cardClass, glassDark, glassLight, hintClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { useMe, useRegister } from "../features/auth/auth.hooks";
import { useCreateMess } from "../features/mess/mess.queries";
import { describeError } from "../lib/errors";
import { IMAGES } from "../lib/images";

/** Common Indian and nearby zones first; every IANA zone the browser knows after them. */
const FIRST_ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Kathmandu", "Asia/Dhaka", "Asia/Singapore", "UTC"];
export function timeZoneOptions(): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...FIRST_ZONES, ...all.filter((z) => !FIRST_ZONES.includes(z))];
}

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
  const register = useRegister();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (me.data) return <Navigate to="/" replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (register.isPending) return;
    const parsed = registerRequestSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    register.mutate(parsed.data, { onSuccess: () => void navigate("/", { replace: true }) });
  }
  const failure = register.isError ? describeError(register.error) : null;

  return (
    <main className="relative isolate flex min-h-screen flex-col overflow-hidden bg-charcoal p-4 sm:p-6">
      <Photo src={IMAGES.website.signInHero} fill tone="dark" priority className="-z-10" imgClassName="object-[72%_center]" />
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-r from-black/45 via-black/15 to-transparent" />
      <div className={`${glassDark} flex w-fit items-center gap-3 px-3.5 py-2.5`}>
        <LogoMark className="size-9" />
        <span className="text-base font-semibold tracking-tight text-white" aria-hidden="true">
          Aaharvatika
        </span>
      </div>
      <div className="flex flex-1 items-center justify-center py-8 lg:justify-start lg:pl-[6vw]">
        <form onSubmit={submit} noValidate className={`${glassLight} w-full max-w-sm space-y-4 p-7 sm:p-8`}>
          <div>
            <h1 className="text-2xl font-semibold">Create an account</h1>
            <p className="mt-1 text-sm text-slate-700">For messwalas and kitchen staff. Students use WhatsApp and need no account.</p>
          </div>
          {failure ? <ErrorBox message={failure.message} requestId={failure.requestId} /> : null}
          <Field id="signup-name" label="Your name" error={errors["name"]}>
            <input id="signup-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-invalid={errors["name"] ? true : undefined} />
          </Field>
          <Field id="signup-email" label="Email" error={errors["email"]}>
            <input id="signup-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} aria-invalid={errors["email"] ? true : undefined} />
          </Field>
          <Field id="signup-password" label="Password" error={errors["password"]} hint="At least 10 characters.">
            <input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
              aria-invalid={errors["password"] ? true : undefined}
            />
          </Field>
          <Button type="submit" variant="primary" loading={register.isPending} className="w-full">
            Create account
          </Button>
          <p className="text-sm text-slate-700">
            Already have an account?{" "}
            <Link to="/login" className={linkClass}>
              Sign in
            </Link>
          </p>
        </form>
      </div>
    </main>
  );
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
 * A new messwala creates their mess. It starts PENDING: setup (time zone, meal times, menus, plans, staff) works at
 * once; students and meal operations start after the platform operator approves it.
 */
export function NewMessPage() {
  const create = useCreateMess();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [timeZone, setTimeZone] = useState("Asia/Kolkata");
  const [error, setError] = useState<string | null>(null);
  const zones = timeZoneOptions();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    const parsed = createMessRequestSchema.safeParse({ name, timeZone });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter the mess name");
    setError(null);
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
          <h1 className="text-2xl font-semibold">Create your mess</h1>
          <p className="mt-1 text-sm text-slate-600">You become its messwala. The mess is reviewed and approved by the Aaharvatika operator before students can be added.</p>
        </div>
        {failure ? <ErrorBox message={failure.message} requestId={failure.requestId} /> : null}
        <Field id="mess-name" label="Mess name" error={error ?? undefined}>
          <input id="mess-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-invalid={error ? true : undefined} />
        </Field>
        <Field id="mess-zone" label="Time zone" hint="Meal times are written in this zone. It cannot change once meal times or menus exist.">
          <select id="mess-zone" value={timeZone} onChange={(e) => setTimeZone(e.target.value)} className={inputClass}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" variant="primary" loading={create.isPending} className="w-full">
          Create mess
        </Button>
      </form>
    </main>
  );
}
