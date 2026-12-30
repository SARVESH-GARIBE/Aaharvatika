import type { WhatsAppConnectionResponse } from "@aaharvatika/shared";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { fieldErrorClass, hintClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDate } from "../../lib/format";
import { Section } from "../billing/ui";
import { useConnectionActions, useWhatsAppConnection } from "./connection.queries";
import { buildPhone, COUNTRIES } from "./phone";
import { cancelEmbeddedSignup, loadFacebookSdk, runEmbeddedSignup, SignupError, type SignupConfig, type WindowState } from "./embedded-signup";

/** Messwala only: the mess's own WhatsApp number. One tap opens Meta's window; the server does the rest. */
export function ConnectionCard({ messId }: { messId: string }) {
  const q = useWhatsAppConnection(messId);
  return (
    <Section title="Connect your WhatsApp Business" id="connection-heading">
      {q.isPending ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {q.isError ? (
        <div className="space-y-2">
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : null}
      {q.data ? <Connection messId={messId} data={q.data} /> : null}
    </Section>
  );
}

/** Meta's script is loaded before any tap, so the tap itself can open the popup. */
function useMetaSdk(config: SignupConfig | null) {
  const [sdk, setSdk] = useState<Awaited<ReturnType<typeof loadFacebookSdk>> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!config) return;
    let current = true;
    loadFacebookSdk(config).then(
      (loaded) => current && setSdk(() => loaded),
      (error: unknown) => current && setFailed(error instanceof SignupError ? error.message : "Meta's window could not be loaded."),
    );
    return () => {
      current = false;
    };
  }, [config?.appId, config?.configId, config?.graphVersion, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => {
    setFailed(null);
    setAttempt((n) => n + 1);
  }, []);
  return { sdk, failed, retry };
}

const wide = "w-full sm:w-auto";
const SLOW_HINT_MS = 15_000;

/** What went wrong and what the messwala should do, for each reason the server records. */
const PROBLEM_TEXT: Record<string, string> = {
  TOKEN_EXPIRED: "The permission you gave Aaharvatika has expired.",
  TOKEN_REFUSED: "WhatsApp no longer accepts the permission you gave Aaharvatika. This happens if it was removed in Meta Business settings or the number was changed.",
  ACCESS_REMOVED: "Access to your WhatsApp Business account was removed in Meta Business settings.",
  TOKEN_UNREADABLE: "The saved permission could not be read.",
};
const problemText = (code: string | null | undefined): string => (code ? PROBLEM_TEXT[code] ?? "WhatsApp stopped accepting messages from this number." : "WhatsApp stopped accepting messages from this number.");

function Connection({ messId, data }: { messId: string; data: WhatsAppConnectionResponse }) {
  const { signup, connection } = data;
  const actions = useConnectionActions(messId);
  const toast = useToast();
  const { sdk, failed, retry } = useMetaSdk(signup);
  const [confirm, setConfirm] = useState<"change" | "disconnect" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pin, setPin] = useState("");
  const [country, setCountry] = useState<string>("+91");
  const [national, setNational] = useState("");
  const [numberError, setNumberError] = useState<string | null>(null);
  const needsReconnect = connection?.status === "NEEDS_RECONNECT";
  const isConnected = connection?.status === "CONNECTED";
  const needsPin = actions.connect.error instanceof ApiError && actions.connect.error.code === "META_PIN_MISMATCH";
  const [askPin, setAskPin] = useState(false);
  if (needsPin && !askPin) setAskPin(true);
  const busy = waiting || actions.connect.isPending;
  // Meta sends nothing while its window is open, so after a while say what to do if no window appeared.
  const [slow, setSlow] = useState(false);
  const [windowState, setWindowState] = useState<WindowState | null>(null);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  // The form is shown for a first connection, a reconnect, and while changing the number.
  const [changing, setChanging] = useState(false);
  const showForm = Boolean(signup) && (!connection || needsReconnect || changing);

  /** Must run directly from a tap: browsers block popups otherwise. */
  const connect = () => {
    if (!sdk || !signup) return;
    const number = buildPhone(country, national);
    if (!number.ok) {
      setNumberError(number.message);
      return;
    }
    setNumberError(null);
    setProblem(null);
    actions.connect.reset();
    setWaiting(true);
    setWindowState(null);
    runEmbeddedSignup(sdk, signup, setWindowState).then(
      (result) => {
        setWaiting(false);
        setSaving(true);
        actions.connect.mutate(
          { ...result, phone: number.phone, ...(pin.length === 6 ? { pin } : {}) },
          {
            onSuccess: () => {
              setAskPin(false);
              setPin("");
              setChanging(false);
              toast.show("success", "WhatsApp Business is connected.");
            },
            onSettled: () => setSaving(false),
          },
        );
      },
      (error: unknown) => {
        setWaiting(false);
        setProblem(error instanceof SignupError ? (error.detail ? `${error.message} (${error.detail})` : error.message) : "Meta's window could not be opened. Please try again.");
      },
    );
  };

  const test = () => actions.check.mutate();

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={!connection ? "neutral" : needsReconnect ? "warning" : "success"}>
          {!connection ? "Not connected" : needsReconnect ? "Reconnect needed" : "WhatsApp Connected"}
        </Badge>
        {connection ? <span className="text-lg font-semibold">{connection.displayPhoneNumber}</span> : null}
      </div>

      {!connection ? (
        <p className="text-slate-700">
          Connect your own WhatsApp Business number to send meal notices, confirm payments and answer students.
        </p>
      ) : null}

      {isConnected ? (
        <dl className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md bg-canvas px-3 py-2">
            <dt className="text-xs text-slate-600">Business name</dt>
            <dd className="font-medium">{connection.verifiedName ?? "Not shown by Meta yet"}</dd>
          </div>
          <div className="rounded-md bg-canvas px-3 py-2">
            <dt className="text-xs text-slate-600">Connected on</dt>
            <dd className="font-medium">{formatDate(connection.connectedAt)}</dd>
          </div>
        </dl>
      ) : null}

      {needsReconnect ? (
        <div className="space-y-1 text-slate-700">
          <p>{problemText(connection?.problem)}</p>
          <p>Messages are waiting. Enter the same number below and press Reconnect to send them.</p>
        </div>
      ) : null}

      {!signup && !connection ? (
        <Alert tone="info" title="Not set up on this server yet">
          Connecting WhatsApp Business has not been switched on for this Aaharvatika server. Please contact support, and you will be able to connect here
          once it is.
        </Alert>
      ) : null}

      {showForm ? (
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            connect();
          }}
        >
          <div>
            <label htmlFor="whatsapp-number" className={labelClass}>
              WhatsApp Business number
            </label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <select aria-label="Country" className={`${inputClass} sm:w-56`} value={country} disabled={busy} onChange={(e) => setCountry(e.target.value)}>
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <input
                id="whatsapp-number"
                className={`${inputClass} sm:max-w-xs`}
                inputMode="tel"
                autoComplete="tel-national"
                placeholder="98765 43210"
                aria-invalid={numberError ? true : undefined}
                aria-describedby={numberError ? "whatsapp-number-error" : "whatsapp-number-hint"}
                value={national}
                disabled={busy}
                onChange={(e) => {
                  setNational(e.target.value);
                  setNumberError(null);
                }}
              />
            </div>
            {numberError ? (
              <p id="whatsapp-number-error" role="alert" className={fieldErrorClass}>
                {numberError}
              </p>
            ) : (
              <p id="whatsapp-number-hint" className={hintClass}>
                The number your students will message. You will confirm it with Meta next.
              </p>
            )}
          </div>

          {askPin ? (
            <div className="max-w-xs">
              <label htmlFor="whatsapp-pin" className={labelClass}>
                Your number's 6-digit WhatsApp PIN
              </label>
              <input id="whatsapp-pin" className={inputClass} inputMode="numeric" autoComplete="off" maxLength={6} value={pin} disabled={busy} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
            </div>
          ) : null}

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button type="submit" variant="primary" className={wide} loading={busy} disabled={!sdk || (askPin && pin.length !== 6)}>
              {needsReconnect ? "Reconnect WhatsApp Business" : "Connect WhatsApp Business"}
            </Button>
            {changing ? (
              <Button type="button" className={wide} disabled={busy} onClick={() => setChanging(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
          {waiting ? <p role="status">Waiting for you in Meta's window…</p> : null}
          {waiting && slow ? (
            <div className="space-y-2" role="status">
              <p>
                {windowState === "opened"
                  ? "Meta's window opened. Finish there; if you cannot see it, look for another tab or window."
                  : "No window from Meta was seen. Your browser may have blocked it, or Meta's sign-up setup may be incomplete. Allow pop-ups for this site (in Brave, turn Shields off for it) and try again; if it still does not open, contact support."}
              </p>
              <Button type="button" className={wide} onClick={cancelEmbeddedSignup}>
                Stop waiting
              </Button>
            </div>
          ) : null}
          {saving ? <p role="status">Checking your number and saving the connection…</p> : null}
          <p className="text-xs text-slate-600">
            A new window from Meta opens so you can approve this. You need a Facebook / Meta login that Meta accepts for WhatsApp Business: a Facebook Page is
            not required. A number that is still used in the WhatsApp Business app can't be connected yet, and Meta decides whether a number is eligible.
          </p>
        </form>
      ) : null}

      {problem ?? failed ? <Alert tone="error">{problem ?? failed}</Alert> : null}
      {actions.connect.isError ? <Alert tone="error">{describeError(actions.connect.error).message}</Alert> : null}
      {actions.check.isSuccess && actions.check.data.connection?.status === "CONNECTED" ? <Alert tone="success">Your WhatsApp Business number is working.</Alert> : null}
      {actions.check.isSuccess && actions.check.data.connection?.status === "NEEDS_RECONNECT" ? <Alert tone="warning">{problemText(actions.check.data.connection.problem)} Reconnect below.</Alert> : null}
      {actions.check.isError ? <Alert tone="error">{describeError(actions.check.error).message}</Alert> : null}

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {failed ? (
          <Button className={wide} onClick={retry}>
            Try again
          </Button>
        ) : null}
        {connection ? (
          <>
            {isConnected ? (
              <Button className={wide} loading={actions.check.isPending} onClick={test}>
                Test connection
              </Button>
            ) : null}
            {signup && isConnected && !changing ? (
              <Button className={wide} disabled={busy} onClick={() => setConfirm("change")}>
                Change number
              </Button>
            ) : null}
            <Button className={wide} onClick={() => setConfirm("disconnect")}>
              Disconnect
            </Button>
          </>
        ) : null}
      </div>

      {connection && !needsReconnect ? (
        <p className="text-xs text-slate-600">
          To send meal notices, Meta needs a payment method.{" "}
          <a className={linkClass} href="https://business.facebook.com/wa/manage/home/" target="_blank" rel="noreferrer">
            Add it in Meta
          </a>
        </p>
      ) : null}

      {confirm === "change" ? (
        <ConfirmDialog
          title="Change your WhatsApp number?"
          confirmLabel="Continue"
          pending={false}
          error={null}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            setChanging(true);
          }}
        >
          <p>Students will need to message the new number. Your current number keeps working until the new one is connected.</p>
        </ConfirmDialog>
      ) : null}
      {confirm === "disconnect" ? (
        <ConfirmDialog
          title="Disconnect this WhatsApp number?"
          confirmLabel="Disconnect"
          tone="danger"
          pending={actions.disconnect.isPending}
          error={actions.disconnect.error}
          onCancel={() => {
            setConfirm(null);
            actions.disconnect.reset();
          }}
          onConfirm={() =>
            actions.disconnect.mutate(undefined, {
              onSuccess: () => {
                setConfirm(null);
                toast.show("success", "WhatsApp is disconnected.");
              },
            })
          }
        >
          <p>Students can no longer reach you on WhatsApp, and messages still waiting are cancelled. Your personal assistant link and AI replies also pause until you connect again.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
