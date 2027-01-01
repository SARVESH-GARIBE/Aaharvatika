import { studentLoginRequestSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { buttonClass, fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { getStudentPageInfo } from "../../features/student-page/student-page.api";
import { useStudentLogin, useStudentMe } from "../../features/student-auth/student-auth.hooks";
import { describeError } from "../../lib/errors";

/** Students sign in with the code their own mess sends on WhatsApp. No password is ever created. */
export function StudentSignInPage() {
  const me = useStudentMe();
  const login = useStudentLogin();
  const navigate = useNavigate();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<{ phone?: string; code?: string }>({});

  // Scanned from the wall of a mess: it is named here, and its page opens after signing in.
  const [params] = useSearchParams();
  const messId = params.get("mess");
  const home = messId ? `/student?mess=${encodeURIComponent(messId)}` : "/student";
  const mess = useQuery({ queryKey: ["public", "student-page", messId], queryFn: ({ signal }) => getStudentPageInfo(messId!, signal), enabled: messId !== null, retry: false });

  if (me.data) return <Navigate to={home} replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (login.isPending) return;
    // A bare Indian number is accepted as typed on a phone; anything else must carry its country code.
    const typed = phone.trim();
    const parsed = studentLoginRequestSchema.safeParse({ phone: /^[6-9]\d{9}$/.test(typed.replace(/[\s-]/g, "")) ? `+91${typed.replace(/[\s-]/g, "")}` : typed, code });
    if (!parsed.success) {
      const next: { phone?: string; code?: string } = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] === "code" ? "code" : "phone";
        next[field] ??= field === "code" ? "Enter the 6-digit code from WhatsApp." : "Enter your registered mobile number, e.g. 98765 43210.";
      }
      setErrors(next);
      return;
    }
    setErrors({});
    login.mutate(parsed.data, {
      onSuccess: () => void navigate(home, { replace: true }),
      onError: () => setCode(""),
    });
  }

  const failure = login.isError ? describeError(login.error) : null;

  return (
    <main className="min-h-dvh bg-cream text-charcoal">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="flex items-center gap-3">
          <LogoMark className="size-10" />
          <div>
            <p className="font-display text-xl font-semibold leading-tight tracking-tight text-brand-700">Aaharvatika</p>
            <p className="text-xs text-stone-600">Your mess, made simpler.</p>
          </div>
        </header>

        <form onSubmit={submit} noValidate className="mt-8 space-y-5 rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card" aria-label="Student sign in">
          <div>
            <h1 className="text-xl font-semibold">Student sign in</h1>
            {mess.data ? <p className="mt-1 font-medium">{mess.data.messName}</p> : null}
            <p className="mt-1 text-sm text-stone-600">No password needed. Get a one-time code on WhatsApp.</p>
          </div>

          <ol className="space-y-2 rounded-xl bg-cream p-4 text-sm" aria-label="How to sign in">
            <li><strong>1.</strong> On WhatsApp, open your mess's chat. It is the number that sends you your meal passes.</li>
            <li><strong>2.</strong> Send the word <strong>LOGIN</strong>.</li>
            <li><strong>3.</strong> The reply has a 6-digit code. Enter it below. It works once, for 10 minutes.</li>
          </ol>
          {mess.data?.whatsappUrl ? <a href={mess.data.whatsappUrl} target="_blank" rel="noreferrer" className={`${buttonClass("secondary", "md")} w-full justify-center`}>Get the code on WhatsApp</a> : null}

          {failure ? (
            <Alert tone="error">
              {failure.message}
              {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
            </Alert>
          ) : null}

          <div>
            <label htmlFor="student-phone" className={labelClass}>Registered mobile number</label>
            <input id="student-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value.slice(0, 20))} className={inputClass} aria-invalid={errors.phone ? true : undefined} aria-describedby={errors.phone ? "student-phone-error" : undefined} />
            {errors.phone ? <p id="student-phone-error" className={fieldErrorClass}>{errors.phone}</p> : <p className={hintClass}>The number your mess has for you.</p>}
          </div>
          <div>
            <label htmlFor="student-code" className={labelClass}>6-digit code</label>
            <input id="student-code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className={`${inputClass} tracking-[0.3em]`} aria-invalid={errors.code ? true : undefined} aria-describedby={errors.code ? "student-code-error" : undefined} />
            {errors.code ? <p id="student-code-error" className={fieldErrorClass}>{errors.code}</p> : null}
          </div>

          <Button type="submit" variant="primary" loading={login.isPending} className="w-full">Sign in</Button>
        </form>

        <p className="mt-6 text-center text-xs text-stone-600">Mess owner or staff? <a href="/login" className="font-medium text-brand-700 underline-offset-4 hover:underline">Sign in here</a></p>
      </div>
    </main>
  );
}
