import { studentAccessRegisterSchema, studentAccessRequestSchema, studentAccessVerifySchema, type StudentAccessSignedIn } from "@aaharvatika/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { usePublicKitchenQr, useRegisterStudentAccess, useRequestStudentCode, useScanKitchenQr, useVerifyStudentAccess } from "../../features/dine-in/dine-in.queries";
import { useStudentMe } from "../../features/student-auth/student-auth.hooks";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

type Step = "PHONE" | "CODE" | "REGISTER" | "WAITING";

/**
 * Where the kitchen QR opens (/k/:token), on a phone. Scanning IS taking the meal: after the student proves their
 * number with a one-time code (sent by SMS, never WhatsApp), the server records the meal that is open now and this page
 * goes to the dashboard showing what happened. There is no "mark collected" button anywhere. A new student gives
 * their name once; the mess approves them (or the QR admits them at once, if the messwala allowed it).
 */
export function KitchenQrEntryPage() {
  const { token = "" } = useParams();
  const info = usePublicKitchenQr(token);
  const me = useStudentMe();
  const request = useRequestStudentCode();
  const verify = useVerifyStudentAccess();
  const register = useRegisterStudentAccess();
  const scan = useScanKitchenQr();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("PHONE");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [registrationToken, setRegistrationToken] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ phone?: string; code?: string; name?: string }>({});

  const scanned = useRef(false);
  const done = (answer: StudentAccessSignedIn) => (scanned.current = true, void navigate(`/student?m=${encodeURIComponent(answer.messId)}`, { replace: true, state: { scan: answer.scan } }));

  // Already signed in on this phone: scanning again is a scan, answered by the server, then the dashboard.
  const knownMess = me.data?.memberships.find((m) => info.data && m.messName === info.data.messName)?.messId;
  useEffect(() => {
    if (scanned.current || !info.data || !knownMess) return;
    scanned.current = true;
    scan.mutate(
      { messId: knownMess, token },
      {
        onSuccess: (outcome) => void navigate(`/student?m=${encodeURIComponent(knownMess)}`, { replace: true, state: { scan: outcome } }),
        onError: () => { scanned.current = false; }, // an old session or another mess: fall through to the form
      },
    );
  }, [info.data, knownMess, scan, navigate, token]);

  const typed = phone.trim().replace(/[\s-]/g, "");
  const fullPhone = /^[6-9]\d{9}$/.test(typed) ? `+91${typed}` : typed;

  async function sendCode(event?: FormEvent) {
    event?.preventDefault();
    if (request.isPending) return;
    const parsed = studentAccessRequestSchema.safeParse({ token, phone: fullPhone });
    if (!parsed.success) return setFieldError({ phone: "Enter your mobile number, e.g. 98765 43210." });
    setFieldError({});
    setError(null);
    request.mutate(parsed.data, { onSuccess: () => { setCode(""); setStep("CODE"); }, onError: (e) => setError(describeError(e).message) });
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    if (verify.isPending) return;
    const parsed = studentAccessVerifySchema.safeParse({ token, phone: fullPhone, code, remember });
    if (!parsed.success) return setFieldError({ code: "Enter the 6-digit code from the message." });
    setFieldError({});
    setError(null);
    verify.mutate(parsed.data, {
      onSuccess: (answer) => {
        if (answer.status === "SIGNED_IN") return done(answer);
        if (answer.status === "PENDING_APPROVAL") return setStep("WAITING");
        setRegistrationToken(answer.registrationToken);
        setStep("REGISTER");
      },
      onError: (e) => { setCode(""); setError(describeError(e).message); },
    });
  }

  function submitName(event: FormEvent) {
    event.preventDefault();
    if (register.isPending) return;
    const parsed = studentAccessRegisterSchema.safeParse({ token, phone: fullPhone, registrationToken, name, remember });
    if (!parsed.success) return setFieldError({ name: "Enter your name." });
    setFieldError({});
    setError(null);
    register.mutate(parsed.data, {
      onSuccess: (answer) => (answer.status === "SIGNED_IN" ? done(answer) : setStep("WAITING")),
      onError: (e) => setError(describeError(e).message),
    });
  }

  const qrGone = info.isError && info.error instanceof ApiError && info.error.status === 404;
  const busy = scan.isPending;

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

        {info.isPending || busy ? (
          <div className="mt-8"><ListSkeleton label={busy ? "Recording your meal" : "Opening your mess"} rows={2} /></div>
        ) : qrGone ? (
          <Alert tone="warning" title="This QR code is not valid" className="mt-8">
            It may have been replaced. Ask your mess for the current one at the counter.
          </Alert>
        ) : info.isError ? (
          <div className="mt-8 space-y-3">
            <Alert tone="error">{describeError(info.error).message}</Alert>
            <Button onClick={() => void info.refetch()}>Try again</Button>
          </div>
        ) : !info.data.otpAvailable ? (
          <Alert tone="warning" title="Sign-in codes are not available yet" className="mt-8">
            {info.data.messName} cannot send sign-in codes right now. Please ask the kitchen staff to record your meal.
          </Alert>
        ) : step === "WAITING" ? (
          <Alert tone="success" title="Request sent" className="mt-8">
            {info.data.messName} will approve you shortly. After that, scan this QR again to take your meal. Until then, the kitchen can record your meal.
          </Alert>
        ) : (
          <form onSubmit={step === "PHONE" ? sendCode : step === "CODE" ? submitCode : submitName} noValidate className="mt-8 space-y-5 rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card" aria-label="Collect your meal">
            <div>
              <p className="text-sm text-stone-600">Welcome to</p>
              <h1 className="text-xl font-semibold">{info.data.messName}</h1>
              <p className="mt-1 text-sm text-stone-600">Enter your mobile number to collect your meal. No password needed.</p>
            </div>

            {error ? <Alert tone="error">{error}</Alert> : null}

            {step === "PHONE" ? (
              <>
                <div>
                  <label htmlFor="kq-phone" className={labelClass}>Mobile number</label>
                  <input id="kq-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value.slice(0, 20))} className={inputClass} aria-invalid={fieldError.phone ? true : undefined} />
                  {fieldError.phone ? <p className={fieldErrorClass}>{fieldError.phone}</p> : <p className={hintClass}>We will text you a 6-digit code. It works once, for 10 minutes.</p>}
                </div>
                <Button type="submit" variant="primary" loading={request.isPending} className="w-full">Send code</Button>
              </>
            ) : step === "CODE" ? (
              <>
                <p className="text-sm text-stone-700">A code was sent to <strong>{typed}</strong>. <button type="button" className="text-brand-700 underline" onClick={() => { setStep("PHONE"); setError(null); }}>Change number</button></p>
                <div>
                  <label htmlFor="kq-code" className={labelClass}>6-digit code</label>
                  <input id="kq-code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className={`${inputClass} tracking-[0.3em]`} aria-invalid={fieldError.code ? true : undefined} />
                  {fieldError.code ? <p className={fieldErrorClass}>{fieldError.code}</p> : null}
                </div>
                <label className="flex items-start gap-2 text-sm text-stone-700">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="mt-0.5 size-4 accent-[#C74732]" />
                  <span>Keep me signed in on this phone for 30 days. Do not tick this on a shared phone.</span>
                </label>
                <Button type="submit" variant="primary" loading={verify.isPending} className="w-full">Collect my meal</Button>
                <button type="button" onClick={() => void sendCode()} disabled={request.isPending} className="w-full text-center text-sm text-brand-700 underline">Send a new code</button>
              </>
            ) : (
              <>
                <p className="text-sm text-stone-700">This number is new here. Tell {info.data.messName} who you are.</p>
                <div>
                  <label htmlFor="kq-name" className={labelClass}>Your name</label>
                  <input id="kq-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value.slice(0, 100))} className={inputClass} aria-invalid={fieldError.name ? true : undefined} />
                  {fieldError.name ? <p className={fieldErrorClass}>{fieldError.name}</p> : null}
                </div>
                <Button type="submit" variant="primary" loading={register.isPending} className="w-full">Register</Button>
              </>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
