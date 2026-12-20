import { joinRequestSubmitSchema } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, cardClass, fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { useJoinInfo, useSubmitJoinRequest } from "../../features/join/join.queries";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/**
 * Where a mess's joining QR code leads. The student gives a name and WhatsApp number, then proves the number by
 * sending the prefilled message from it. Nothing here makes them a member: the mess owner approves.
 */
export function JoinPage() {
  const { token = "" } = useParams();
  const info = useJoinInfo(token);
  const submit = useSubmitJoinRequest(token);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});

  const send = (event: FormEvent) => {
    event.preventDefault();
    const parsed = joinRequestSubmitSchema.safeParse({ name, phone });
    if (!parsed.success) {
      const next: { name?: string; phone?: string } = {};
      for (const issue of parsed.error.issues) next[issue.path[0] as "name" | "phone"] ??= issue.message;
      return setErrors(next);
    }
    setErrors({});
    submit.mutate({ name, phone });
  };

  return (
    <main className="mx-auto min-h-screen max-w-md space-y-6 px-4 py-6">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">Join a mess</p>
          <h1 className="truncate text-xl font-semibold text-charcoal">{info.data?.messName ?? "Aaharvatika"}</h1>
          {info.data?.city ? <p className="text-sm text-slate-600">{info.data.city}</p> : null}
        </div>
      </header>

      {info.isPending ? (
        <ListSkeleton label="Loading…" rows={2} />
      ) : info.isError ? (
        info.error instanceof ApiError && info.error.status === 404 ? (
          <Alert tone="info" title="This joining link is not active">
            The mess may have replaced or turned off this link. Ask your mess for the current QR code.
          </Alert>
        ) : (
          <div className="space-y-3">
            <Alert tone="error">{describeError(info.error).message}</Alert>
            <Button onClick={() => void info.refetch()}>Try again</Button>
          </div>
        )
      ) : !info.data.whatsappReady ? (
        <Alert tone="warning" title="Joining is not ready yet">
          {info.data.messName} has not connected its WhatsApp number. Please ask the mess.
        </Alert>
      ) : submit.data ? (
        <section className={`${cardClass} space-y-3 p-5`} aria-label="Confirm your number">
          <h2 className="text-lg font-semibold text-charcoal">One more step</h2>
          <p className="text-sm text-slate-700">
            Send this message to {info.data.messName} on WhatsApp ({submit.data.whatsappNumber}) from the number you entered. Do not change it.
          </p>
          <p className="rounded-lg border border-line bg-canvas px-3 py-2 text-center font-mono text-base">{submit.data.message}</p>
          <a href={submit.data.whatsappUrl} target="_blank" rel="noreferrer" className={`${buttonClass("primary", "md")} w-full justify-center`}>
            Open WhatsApp
          </a>
          <p className="text-sm text-slate-600">After you send it, the mess owner checks your request. You are not a member until they approve it. The code works for 30 minutes.</p>
          <Button variant="ghost" onClick={() => submit.reset()}>
            Start again
          </Button>
        </section>
      ) : (
        <form onSubmit={send} noValidate className={`${cardClass} space-y-4 p-5`}>
          <p className="text-sm text-slate-700">
            Ask to join <strong>{info.data.messName}</strong>.
          </p>
          <div>
            <label className={labelClass} htmlFor="join-name">
              Your name
            </label>
            <input id="join-name" className={inputClass} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(errors.name)} />
            {errors.name ? <p className={fieldErrorClass}>{errors.name}</p> : null}
          </div>
          <div>
            <label className={labelClass} htmlFor="join-phone">
              WhatsApp number
            </label>
            <input id="join-phone" className={inputClass} type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={Boolean(errors.phone)} />
            {errors.phone ? <p className={fieldErrorClass}>{errors.phone}</p> : <p className={hintClass}>A 10-digit Indian mobile number.</p>}
          </div>
          {submit.error ? <Alert tone="error">{describeError(submit.error).message}</Alert> : null}
          <p className="text-xs text-slate-500">By joining you agree that this mess sends you messages about your meals and bills on WhatsApp. Reply STOP to end them.</p>
          <Button type="submit" variant="primary" className="w-full justify-center" loading={submit.isPending}>
            Continue
          </Button>
        </form>
      )}
    </main>
  );
}
