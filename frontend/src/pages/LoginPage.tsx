import { loginRequestSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { LogoMark } from "../components/ui/icons";
import { Photo } from "../components/ui/Photo";
import { glassDark, glassLight, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { useLogin, useMe } from "../features/auth/auth.hooks";
import { describeError } from "../lib/errors";
import { IMAGES } from "../lib/images";

/** Only same-site paths are accepted as a place to return to (never "//host" or a full URL). */
function safeReturnPath(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : "/";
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

  if (me.data) return <Navigate to={returnTo} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (login.isPending) return;
    setFormError(null);
    const parsed = loginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFormError("Enter your email address and password.");
      return;
    }
    login.mutate(parsed.data, { onSuccess: () => void navigate(returnTo, { replace: true }) });
  }

  const failure = login.isError ? describeError(login.error) : null;

  return (
    // Full-bleed photo for the whole page; brand, form and tagline float above it on frosted panels.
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
        <form onSubmit={submit} noValidate className={`${glassLight} w-full max-w-sm space-y-5 p-7 sm:p-8`}>
          <div>
            <h1 className="text-xl font-semibold sm:text-2xl">Aaharvatika</h1>
            <p className="mt-1 text-sm text-slate-700">Sign in to the Messwala Panel or the Kitchen</p>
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
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass}
            />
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
        </form>
      </div>

      <div className={`${glassDark} hidden max-w-md space-y-1 p-5 sm:block`}>
        <p className="text-lg font-semibold leading-snug text-white">Run your mess kitchen with calm, clear menus.</p>
        <p className="text-sm text-white/80">Plan the week, publish what is served, and keep every student informed on WhatsApp.</p>
      </div>
    </main>
  );
}
