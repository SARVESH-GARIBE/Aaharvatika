import { createMessRequestSchema, MAHARASHTRA_CITIES, registerRequestSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { LogoMark, UndoIcon } from "../components/ui/icons";
import { Photo } from "../components/ui/Photo";
import { backLinkClass, cardClass, glassDark, glassLight, hintClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { useMe, useRegister } from "../features/auth/auth.hooks";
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
            <h1 className="text-xl font-semibold sm:text-2xl">Create an account</h1>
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
          <select id="mess-city" value={city} onChange={(e) => (setCity(e.target.value), setCityError(null))} className={inputClass} aria-invalid={cityError ? true : undefined}>
            <option value="" disabled>
              Choose a city
            </option>
            {MAHARASHTRA_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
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
