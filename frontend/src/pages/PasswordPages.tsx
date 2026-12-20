import { forgotPasswordRequestSchema, resetPasswordRequestSchema } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { PasswordInput } from "../components/ui/PasswordInput";
import { buttonClass, hintClass, inputClass, labelClass, linkClass } from "../components/ui/styles";
import { AuthShell } from "../features/auth/AuthShell";
import { getResetAvailability, requestPasswordReset, resetPassword } from "../features/auth/auth.api";
import { describeError } from "../lib/errors";
import { ME_KEY } from "../lib/query-client";

function Heading({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <h1 className="text-xl font-semibold sm:text-2xl">{title}</h1>
      <p className="mt-1 text-sm text-slate-700">{text}</p>
    </div>
  );
}

function Failure({ error }: { error: unknown }) {
  const { message, requestId } = describeError(error);
  return (
    <Alert tone="error">
      {message}
      {requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {requestId}</span> : null}
    </Alert>
  );
}

const BackToSignIn = () => (
  <p className="text-center text-sm">
    <Link to="/login" className={linkClass}>
      Back to sign in
    </Link>
  </p>
);

/** Ask for a reset link. Says plainly when this server cannot send email, instead of pretending. */
export function ForgotPasswordPage() {
  // If the question cannot be asked, the form is shown and the server has the last word.
  const availability = useQuery({ queryKey: ["auth", "reset-availability"], queryFn: getResetAvailability, retry: false });
  const request = useMutation({ mutationFn: requestPasswordReset });
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (request.isPending) return;
    const parsed = forgotPasswordRequestSchema.safeParse({ email });
    setError(parsed.success ? null : "Enter a valid email address.");
    if (parsed.success) request.mutate(parsed.data);
  }

  if (availability.data?.available === false) {
    return (
      <AuthShell onSubmit={(e) => e.preventDefault()}>
        <Heading title="Forgot your password?" text="Password recovery" />
        <Alert tone="warning" title="Reset by email is not available yet">
          Email sending is not set up, so no reset link can be sent. Please contact Aaharvatika support.
        </Alert>
        <BackToSignIn />
      </AuthShell>
    );
  }

  return (
    <AuthShell onSubmit={submit}>
      <Heading title="Forgot your password?" text="Enter your registered email and we will send a reset link." />
      {request.isError ? <Failure error={request.error} /> : null}
      {request.data ? (
        request.data.delivered ? (
          <Alert tone="success" title="Check your email">
            If an account exists for {request.variables?.email}, a reset link is on its way. It expires in 30 minutes.
          </Alert>
        ) : (
          <Alert tone="warning" title="Development mode: no email was sent">
            If the account exists, the reset link was written to the server log.
          </Alert>
        )
      ) : null}
      <div>
        <label htmlFor="forgot-email" className={labelClass}>
          Email
        </label>
        <input id="forgot-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} aria-invalid={error ? true : undefined} />
        {error ? <p className="mt-1.5 text-sm text-red-700">{error}</p> : null}
      </div>
      <Button type="submit" variant="primary" loading={request.isPending} disabled={availability.isPending} className="w-full">
        Send reset link
      </Button>
      <BackToSignIn />
    </AuthShell>
  );
}

/** Opened from the emailed link; the token is after the #, so it is not sent with the page request. */
export function ResetPasswordPage() {
  const token = useLocation().hash.slice(1);
  const client = useQueryClient();
  const reset = useMutation({
    mutationFn: resetPassword,
    // Every session of the account was signed out, including this browser's if it had one.
    onSuccess: () => client.setQueryData(ME_KEY, null),
  });
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reset.isPending || !token) return;
    const parsed = resetPasswordRequestSchema.safeParse({ token, newPassword: password });
    if (!parsed.success) return setError(parsed.error.issues[0]?.path[0] === "newPassword" ? parsed.error.issues[0].message : "This reset link is incomplete.");
    if (password !== again) return setError("The two passwords do not match.");
    setError(null);
    reset.mutate(parsed.data);
  }

  if (reset.isSuccess) {
    return (
      <AuthShell onSubmit={(e) => e.preventDefault()}>
        <Heading title="Password changed" text="You have been signed out everywhere." />
        <Alert tone="success">Your new password is saved. Sign in with it to continue.</Alert>
        <Link to="/login" className={`${buttonClass("primary")} w-full`}>
          Sign in
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell onSubmit={submit}>
      <Heading title="Set a new password" text="Choose a password you have not used here before." />
      {!token ? <Alert tone="error">This reset link is incomplete. Ask for a new one.</Alert> : null}
      {error ? <Alert tone="error">{error}</Alert> : reset.isError ? <Failure error={reset.error} /> : null}
      <div>
        <label htmlFor="new-password" className={labelClass}>
          New password
        </label>
        <PasswordInput id="new-password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <p className={hintClass}>At least 10 characters.</p>
      </div>
      <div>
        <label htmlFor="confirm-password" className={labelClass}>
          Confirm password
        </label>
        <PasswordInput id="confirm-password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
      </div>
      <Button type="submit" variant="primary" loading={reset.isPending} disabled={!token} className="w-full">
        Save new password
      </Button>
      <p className="text-center text-sm">
        <Link to="/forgot-password" className={linkClass}>
          Request a new link
        </Link>
      </p>
    </AuthShell>
  );
}
