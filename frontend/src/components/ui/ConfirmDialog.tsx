import type { ReactNode } from "react";
import { describeError, type DescribedError } from "../../lib/errors";
import { Alert } from "./Alert";
import { Button } from "./Button";
import { Modal } from "./Modal";

interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  tone?: "primary" | "danger";
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
  /** Turns a failure into a message; defaults to the app-wide one. */
  describe?: (error: unknown) => DescribedError;
}

/** A yes/no question with the consequences spelled out, and the server's answer if it fails. */
export function ConfirmDialog({ title, confirmLabel, tone = "primary", pending, error, onConfirm, onCancel, children, describe = describeError }: ConfirmDialogProps) {
  const failure = error ? describe(error) : null;
  return (
    <Modal title={title} onClose={onCancel} busy={pending}>
      <div className="space-y-3 text-sm text-slate-700">{children}</div>
      {failure ? (
        <Alert tone="error" className="mt-4">
          {failure.message}
          {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
        </Alert>
      ) : null}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button variant={tone} loading={pending} onClick={onConfirm} data-autofocus>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
