import { loginRequestSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { useLogin, useMe } from "../features/auth/auth.hooks";
import { describeError } from "../lib/errors";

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
    <main className="grid min-h-screen place-items-center px-4">
      <form onSubmit={submit} noValidate className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold text-emerald-900">Aaharvatika</h1>
          <p className="text-sm text-slate-600">Sign in to the Messwala Panel</p>
        </div>

        {formError || failure ? (
          <Alert tone="error">
            {formError ?? failure?.message}
            {failure?.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
          </Alert>
        ) : null}

        <div>
          <label htmlFor="email" className="text-sm font-medium">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 block min-h-10 w-full rounded-md border border-slate-300 px-3 text-sm"
          />
        </div>
        <div>
          <label htmlFor="password" className="text-sm font-medium">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 block min-h-10 w-full rounded-md border border-slate-300 px-3 text-sm"
          />
        </div>
        <Button type="submit" variant="primary" loading={login.isPending} className="w-full">
          Sign in
        </Button>
      </form>
    </main>
  );
}
