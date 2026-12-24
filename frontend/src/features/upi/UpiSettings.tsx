import { upiIdSchema, type UpiAccountView, type UpiSettingsResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button, CancelButton } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PlusIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { fieldErrorClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { describeError } from "../../lib/errors";
import { QrCode } from "../meals/QrCode";
import { addUpiAccount, editUpiAccount, getUpiSettings, removeUpiAccount, setPrimaryUpiAccount } from "./upi.api";

const key = (messId: string) => ["mess", messId, "upi"] as const;

/** The mess's UPI accounts and the QR they pay (shared with the profile summary, so both read one cache entry). */
export const useUpiSettings = (messId: string, enabled = true) => useQuery({ queryKey: key(messId), queryFn: ({ signal }) => getUpiSettings(messId, signal), enabled });
const nameOf = (account: UpiAccountView) => account.upiId ?? "Unreadable UPI ID";

/** The mess's UPI accounts. Students' QR codes pay the primary one; the server only ever sends the IDs masked. */
export function UpiSettings({ messId, disabled }: { messId: string; disabled: boolean }) {
  const settings = useUpiSettings(messId);
  if (settings.isPending) return <ListSkeleton label="Loading UPI details…" rows={1} />;
  if (settings.isError) {
    return (
      <div className="space-y-2">
        <Alert tone="error">{describeError(settings.error).message}</Alert>
        <Button onClick={() => void settings.refetch()}>Try again</Button>
      </div>
    );
  }
  return <Accounts messId={messId} disabled={disabled} saved={settings.data} />;
}

type Open = { kind: "add" } | { kind: "edit" | "primary" | "remove"; account: UpiAccountView };

function Accounts({ messId, disabled, saved }: { messId: string; disabled: boolean; saved: UpiSettingsResponse }) {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<Open | null>(null);
  const change = useMutation({
    mutationFn: (v: { run: () => Promise<UpiSettingsResponse>; done: string }) => v.run(),
    onSuccess: (next, v) => {
      client.setQueryData(key(messId), next);
      setOpen(null);
      toast.show("success", v.done);
    },
  });
  const show = (next: Open | null) => {
    change.reset();
    setOpen(next);
  };
  const { accounts } = saved;
  const primary = accounts.find((a) => a.primary);

  return (
    <div className="flex flex-wrap items-start gap-5">
      <div className="min-w-0 flex-[1_1_18rem] space-y-3">
      {accounts.length === 0 ? <p className="text-sm text-[#6b6158]">No UPI ID added yet.</p> : null}
      {primary && primary.upiId === null ? <Alert tone="warning">Your primary UPI ID cannot be read any more, so students see no QR code. Edit it and enter it again.</Alert> : null}
      {accounts.length > 0 ? (
        <ul aria-label="UPI accounts" className="space-y-2.5">
          {accounts.map((account) =>
            open?.kind === "edit" && open.account.id === account.id ? (
              <li key={account.id}>
                <UpiIdForm
                  label={`New UPI ID for ${nameOf(account)}`}
                  hint={account.primary ? "This is your primary UPI ID: new QR codes will pay the ID you enter here." : null}
                  pending={change.isPending}
                  error={change.error}
                  onCancel={() => show(null)}
                  onSubmit={(upiId) => change.mutate({ run: () => editUpiAccount(messId, account.id, upiId), done: "UPI ID updated." })}
                />
              </li>
            ) : (
              <li key={account.id} aria-label={nameOf(account)} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[1.125rem] border px-4 py-3.5 ${account.primary ? "border-[#efc0b3] bg-brand-50" : "border-[#efe6da] bg-white"}`}>
                <div className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-2">
                  <span className="min-w-0 text-[0.9375rem] font-semibold break-all text-charcoal">{nameOf(account)}</span>
                  {account.primary ? <span className="rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white">Primary</span> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {!account.primary && account.upiId !== null ? (
                    <Button size="xs" disabled={disabled} aria-label={`Make ${nameOf(account)} primary`} onClick={() => show({ kind: "primary", account })}>
                      Make primary
                    </Button>
                  ) : null}
                  <Button size="xs" disabled={disabled} aria-label={`Edit ${nameOf(account)}`} onClick={() => show({ kind: "edit", account })}>
                    Edit
                  </Button>
                  <Button size="xs" disabled={disabled || (account.primary && accounts.length > 1)} title={account.primary && accounts.length > 1 ? "Make another UPI ID primary first" : undefined} aria-label={`Remove ${nameOf(account)}`} onClick={() => show({ kind: "remove", account })}>
                    Remove
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      ) : null}

      {open?.kind === "add" ? (
        <UpiIdForm label="UPI ID" hint={null} pending={change.isPending} error={change.error} onCancel={() => show(null)} onSubmit={(upiId) => change.mutate({ run: () => addUpiAccount(messId, upiId), done: "UPI ID added." })} />
      ) : (
        <Button disabled={disabled} onClick={() => show({ kind: "add" })} className="w-full sm:w-auto">
          <PlusIcon className="size-4" />
          {accounts.length === 0 ? "Add UPI ID" : "Add another UPI ID"}
        </Button>
      )}
      </div>

      {saved.payment ? (
        <div className="flex flex-[0_1_15rem] flex-col items-center gap-2 rounded-[1.375rem] border border-[#f3ece2] bg-cream p-4 text-center">
          <p className="text-xs font-semibold tracking-[0.04em] text-brand-700 uppercase">Students pay this account</p>
          <QrCode rows={saved.payment.qr.rows} label={`UPI QR code for ${saved.payment.upiId}`} className="size-48 rounded-lg" />
          <p className="text-sm font-medium break-all text-charcoal">{saved.payment.upiId}</p>
          <p className="text-xs text-[#6b6158]">Scan it once with your own UPI app and confirm it shows your name.</p>
        </div>
      ) : null}

      {open?.kind === "primary" ? (
        <ConfirmDialog title="Change the primary UPI ID?" confirmLabel="Make primary" pending={change.isPending} error={change.error} onCancel={() => show(null)} onConfirm={() => change.mutate({ run: () => setPrimaryUpiAccount(messId, open.account.id), done: "Primary UPI ID changed." })}>
          <p>
            New payment QR codes, including ones opened from links you already sent, will pay <strong className="break-all">{nameOf(open.account)}</strong>.
          </p>
          <p>A QR code someone has already saved or printed keeps paying the old UPI ID.</p>
        </ConfirmDialog>
      ) : null}
      {open?.kind === "remove" ? (
        <ConfirmDialog title="Remove this UPI ID?" confirmLabel="Remove" tone="danger" pending={change.isPending} error={change.error} onCancel={() => show(null)} onConfirm={() => change.mutate({ run: () => removeUpiAccount(messId, open.account.id), done: "UPI ID removed." })}>
          <p>
            <strong className="break-all">{nameOf(open.account)}</strong> will be removed.{open.account.primary ? " It is your only UPI ID, so students will no longer see a payment QR code." : ""}
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function UpiIdForm({ label, hint, pending, error, onSubmit, onCancel }: { label: string; hint: string | null; pending: boolean; error: unknown; onSubmit: (upiId: string) => void; onCancel: () => void }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = upiIdSchema.safeParse(value);
    setInvalid(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter a valid UPI ID"));
    if (parsed.success) onSubmit(parsed.data);
  }

  return (
    <form noValidate onSubmit={submit} className="space-y-3 rounded-xl border border-line bg-canvas p-3">
      <div>
        <label htmlFor={id} className={labelClass}>
          {label}
        </label>
        <input id={id} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="name@okbank" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={invalid ? true : undefined} className={inputClass} />
        {invalid ? <p className={fieldErrorClass}>{invalid}</p> : null}
        <p className={hintClass}>{hint ? `${hint} ` : ""}Check it carefully. We can only check that it looks like a UPI ID, not that it is yours.</p>
      </div>
      {error ? <Alert tone="error">{describeError(error).message}</Alert> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm" loading={pending}>
          Save UPI ID
        </Button>
        <CancelButton onClick={onCancel} disabled={pending} />
      </div>
    </form>
  );
}
