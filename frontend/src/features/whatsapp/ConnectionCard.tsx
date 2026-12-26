import type { WhatsAppConnectionResponse } from "@aaharvatika/shared";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { Section } from "../billing/ui";
import { useConnectionActions, useWhatsAppConnection } from "./connection.queries";
import { loadFacebookSdk, runEmbeddedSignup, SignupError, type SignupConfig } from "./embedded-signup";

/** Messwala only: the mess's own WhatsApp number. One tap opens Meta's window; the server does the rest. */
export function ConnectionCard({ messId }: { messId: string }) {
  const q = useWhatsAppConnection(messId);
  return (
    <Section title="Your mess's WhatsApp number" id="connection-heading">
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
  const [pin, setPin] = useState("");
  const needsReconnect = connection?.status === "NEEDS_RECONNECT";
  const needsPin = actions.connect.error instanceof ApiError && actions.connect.error.code === "META_PIN_MISMATCH";
  const [askPin, setAskPin] = useState(false);
  if (needsPin && !askPin) setAskPin(true);
  const busy = waiting || actions.connect.isPending;

  /** Must run directly from a tap: browsers block popups otherwise. */
  const connect = () => {
    if (!sdk || !signup) return;
    setProblem(null);
    actions.connect.reset();
    setWaiting(true);
    runEmbeddedSignup(sdk, signup).then(
      (result) => {
        setWaiting(false);
        actions.connect.mutate(
          { ...result, ...(pin.length === 6 ? { pin } : {}) },
          {
            onSuccess: () => {
              setAskPin(false);
              setPin("");
              toast.show("success", "WhatsApp is connected.");
            },
          },
        );
      },
      (error: unknown) => {
        setWaiting(false);
        setProblem(error instanceof SignupError ? error.message : "Meta's window could not be opened.");
      },
    );
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={!connection ? "neutral" : needsReconnect ? "warning" : "success"}>{!connection ? "Not connected" : needsReconnect ? "Reconnect needed" : "Connected"}</Badge>
        {connection ? <span className="text-lg font-semibold">{connection.displayPhoneNumber}</span> : null}
      </div>

      {!connection ? <p className="text-slate-700">Students message this number, and replies come from it.</p> : null}
      {needsReconnect ? (
        <div className="space-y-1 text-slate-700">
          <p>{problemText(connection?.problem)}</p>
          <p>Messages are waiting. Press Reconnect and choose the same number to send them.</p>
        </div>
      ) : null}

      {!signup && !connection ? <Alert tone="info">Connecting WhatsApp isn't available yet.</Alert> : null}

      {askPin ? (
        <div className="max-w-xs">
          <label htmlFor="whatsapp-pin" className={labelClass}>
            Your number's 6-digit WhatsApp PIN
          </label>
          <input id="whatsapp-pin" className={inputClass} inputMode="numeric" autoComplete="off" maxLength={6} value={pin} disabled={busy} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        </div>
      ) : null}

      {problem ?? failed ? <Alert tone="error">{problem ?? failed}</Alert> : null}
      {actions.connect.isError ? <Alert tone="error">{describeError(actions.connect.error).message}</Alert> : null}

      {signup || connection ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {signup && (!connection || needsReconnect || askPin) ? (
            <Button variant="primary" className={wide} loading={busy} disabled={!sdk || (askPin && pin.length !== 6)} onClick={connect}>
              {needsReconnect ? "Reconnect" : "Connect WhatsApp"}
            </Button>
          ) : null}
          {failed ? (
            <Button className={wide} onClick={retry}>
              Try again
            </Button>
          ) : null}
          {connection ? (
            <>
              {signup ? (
                <Button className={wide} loading={busy && !needsReconnect} disabled={!sdk || busy} onClick={() => setConfirm("change")}>
                  Change number
                </Button>
              ) : null}
              <Button className={wide} onClick={() => setConfirm("disconnect")}>
                Disconnect
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {signup && !connection ? (
        <p className="text-xs text-slate-600">You'll sign in with Facebook and choose your number. It must be able to get an SMS or call, and not be in use on WhatsApp.</p>
      ) : null}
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
            connect();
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
          <p>Students can no longer reach you on WhatsApp, and messages still waiting are cancelled.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
