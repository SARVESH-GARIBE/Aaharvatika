import { studentAccessVerifySchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { usePublicKitchenQr, useVerifyStudentAccess } from "../../features/dine-in/dine-in.queries";
import { useStudentMe } from "../../features/student-auth/student-auth.hooks";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/**
 * Where the kitchen QR opens (/k/:token), on a phone. The token names the mess only. The student proves the number
 * with the one-time code the mess's own WhatsApp sends when they send it the word LOGIN; no password, no app.
 */
export function KitchenQrEntryPage() {
  const { token = "" } = useParams();
  const info = usePublicKitchenQr(token);
  const me = useStudentMe();
  const verify = useVerifyStudentAccess();
  const navigate = useNavigate();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [errors, setErrors] = useState<{ phone?: string; code?: string }>({});

  // Already signed in on this phone: straight to the dashboard (a student of several messes picks one there).
  if (me.data && me.data.memberships.length > 0 && info.data) return <Navigate to="/student" replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (verify.isPending) return;
    const typed = phone.trim().replace(/[\s-]/g, "");
    const parsed = studentAccessVerifySchema.safeParse({ token, phone: /^[6-9]\d{9}$/.test(typed) ? `+91${typed}` : typed, code, remember });
    if (!parsed.success) {
      const next: { phone?: string; code?: string } = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "code") next.code ??= "Enter the 6-digit code from WhatsApp.";
        else if (issue.path[0] === "phone") next.phone ??= "Enter your registered mobile number, e.g. 98765 43210.";
      }
      setErrors(next);
      return;
    }
    setErrors({});
    verify.mutate(parsed.data, {
      onSuccess: (session) => void navigate(`/student?m=${encodeURIComponent(session.messId)}`, { replace: true }),
      onError: () => setCode(""),
    });
  }

  const failure = verify.isError ? describeError(verify.error) : null;
  const qrGone = info.isError && info.error instanceof ApiError && info.error.status === 404;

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

        {info.isPending ? (
          <div className="mt-8"><ListSkeleton label="Opening your mess" rows={2} /></div>
        ) : qrGone ? (
          <Alert tone="warning" title="This QR code is not valid" className="mt-8">
            It may have been replaced. Ask your mess for the current one at the counter.
          </Alert>
        ) : info.isError ? (
          <div className="mt-8 space-y-3">
            <Alert tone="error">{describeError(info.error).message}</Alert>
            <Button onClick={() => void info.refetch()}>Try again</Button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="mt-8 space-y-5 rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card" aria-label="Student sign in">
            <div>
              <p className="text-sm text-stone-600">Welcome to</p>
              <h1 className="text-xl font-semibold">{info.data.messName}</h1>
              <p className="mt-1 text-sm text-stone-600">See your meals for today. No password needed.</p>
            </div>

            <ol className="space-y-2 rounded-xl bg-cream p-4 text-sm" aria-label="How to sign in">
              <li><strong>1.</strong> Send the word <strong>LOGIN</strong> to the mess on WhatsApp.</li>
              <li><strong>2.</strong> The reply has a 6-digit code. It works once, for 10 minutes.</li>
              <li><strong>3.</strong> Enter your number and the code below.</li>
            </ol>
            {info.data.whatsappUrl ? (
              <a href={info.data.whatsappUrl} target="_blank" rel="noopener noreferrer" className="block rounded-xl bg-brand-700 px-4 py-3 text-center font-medium text-white hover:bg-brand-800">
                Open WhatsApp and send LOGIN
              </a>
            ) : (
              <Alert tone="warning">This mess has not connected WhatsApp yet, so no code can be sent. Ask the mess.</Alert>
            )}

            {failure ? <Alert tone="error">{failure.message}</Alert> : null}

            <div>
              <label htmlFor="kq-phone" className={labelClass}>Registered mobile number</label>
              <input id="kq-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value.slice(0, 20))} className={inputClass} aria-invalid={errors.phone ? true : undefined} />
              {errors.phone ? <p className={fieldErrorClass}>{errors.phone}</p> : <p className={hintClass}>The number your mess has for you.</p>}
            </div>
            <div>
              <label htmlFor="kq-code" className={labelClass}>6-digit code</label>
              <input id="kq-code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className={`${inputClass} tracking-[0.3em]`} aria-invalid={errors.code ? true : undefined} />
              {errors.code ? <p className={fieldErrorClass}>{errors.code}</p> : null}
            </div>
            <label className="flex items-start gap-2 text-sm text-stone-700">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="mt-0.5 size-4 accent-[#C74732]" />
              <span>Keep me signed in on this phone for 30 days. Do not tick this on a shared phone.</span>
            </label>

            <Button type="submit" variant="primary" loading={verify.isPending} className="w-full">Show my meals</Button>
          </form>
        )}
      </div>
    </main>
  );
}
