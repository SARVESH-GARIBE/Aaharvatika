import { indianPhoneSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { usePublicKitchenQr, useRequestStudentCode, useVerifyStudentCode } from "../../features/student-access/student-access.queries";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/**
 * Where a mess's Kitchen QR leads. The QR names the mess and nothing else, so the student says who they are with their
 * own mobile number and proves it with a one-time code. Only then does their own dashboard open. The answer to "send me
 * a code" is the same for every number, so this page cannot be used to find out who studies at the mess.
 */
export function KitchenQrEntryPage() {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const info = usePublicKitchenQr(token);
  const request = useRequestStudentCode();
  const verify = useVerifyStudentCode();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const asked = request.isSuccess;

  const ask = (event: FormEvent) => {
    event.preventDefault();
    const parsed = indianPhoneSchema.safeParse(phone);
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Enter your mobile number");
    setProblem(null);
    request.mutate({ token, phone: parsed.data });
  };
  const prove = (event: FormEvent) => {
    event.preventDefault();
    const parsed = indianPhoneSchema.safeParse(phone);
    if (!parsed.success || !/^\d{6}$/.test(code.trim())) return setProblem("Enter the 6-digit code we sent you");
    setProblem(null);
    verify.mutate({ token, phone: parsed.data, code: code.trim(), remember }, { onSuccess: () => navigate("/student", { replace: true }) });
  };

  return (
    <main className="mx-auto min-h-screen max-w-md space-y-6 px-4 py-6">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">Open my dashboard</p>
          <h1 className="truncate text-xl font-semibold text-charcoal">{info.data?.messName ?? "Aaharvatika"}</h1>
        </div>
      </header>

      {info.isPending ? (
        <ListSkeleton label="Loading…" rows={2} />
      ) : info.isError ? (
        info.error instanceof ApiError && info.error.status === 404 ? (
          <Alert tone="info" title="This QR code is not active">
            The mess may have replaced or turned off this QR code. Ask the mess for the current one.
          </Alert>
        ) : (
          <div className="space-y-3">
            <Alert tone="error">{describeError(info.error).message}</Alert>
            <Button onClick={() => void info.refetch()}>Try again</Button>
          </div>
        )
      ) : !info.data.otpAvailable ? (
        <Alert tone="warning" title="Codes cannot be sent yet">
          {info.data.messName} has not switched on phone verification. Ask the mess to send you your personal dashboard link on WhatsApp.
        </Alert>
      ) : (
        <form onSubmit={asked ? prove : ask} noValidate className={`${cardClass} space-y-4 p-5`}>
          <div>
            <label className={labelClass} htmlFor="kq-phone">
              Your mobile number
            </label>
            <input id="kq-phone" className={inputClass} type="tel" inputMode="tel" autoComplete="tel" value={phone} disabled={asked} onChange={(e) => setPhone(e.target.value)} aria-invalid={Boolean(problem && !asked)} />
            {!asked ? <p className={hintClass}>The number your mess has for you. We send a one-time code to it.</p> : null}
          </div>
          {asked ? (
            <>
              <Alert tone="info">If this number is registered with {info.data.messName}, a 6-digit code is on its way. It works once, for 10 minutes.</Alert>
              <div>
                <label className={labelClass} htmlFor="kq-code">
                  6-digit code
                </label>
                <input id="kq-code" className={inputClass} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={Boolean(problem)} />
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep me signed in on this phone
              </label>
            </>
          ) : null}
          {problem ? <p className={fieldErrorClass}>{problem}</p> : null}
          {request.error ? <Alert tone="error">{describeError(request.error).message}</Alert> : null}
          {verify.error ? <Alert tone="error">{describeError(verify.error).message}</Alert> : null}
          <Button type="submit" variant="primary" className="w-full justify-center" loading={request.isPending || verify.isPending}>
            {asked ? "Open my dashboard" : "Send me a code"}
          </Button>
          {asked ? (
            <Button variant="ghost" onClick={() => (request.reset(), verify.reset(), setCode(""))}>
              Use a different number
            </Button>
          ) : null}
        </form>
      )}
    </main>
  );
}
