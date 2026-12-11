import { PERMISSIONS, type LedgerEntryType, type MealAdjustmentKind } from "@aaharvatika/shared";
import { useId, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button, CancelButton } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { Modal } from "../../components/ui/Modal";
import { cardClass, fieldErrorClass, hintClass, inputClass, labelClass, textareaClass } from "../../components/ui/styles";
import { useMess } from "../../routes/mess-context";
import { can } from "../auth/permissions";
import { describeBillingError } from "./billing-errors";
import { describeBalance, formatPaise, formatSigned } from "./money";

export interface BillingAccess {
  messId: string;
  /** billing:manage — plans, policy, subscriptions, adjustments, cycles, reconciliation. */
  mayManage: boolean;
  /** payments:record — payments, refunds, reversals. */
  mayRecord: boolean;
}

/**
 * Billing screens need `billing:view` (MESSWALA only). Student billing needs an ACTIVE mess; setup screens (policy,
 * plans, items) also work while the mess is PENDING. The server checks all of this again on every request.
 */
export function BillingGate({ children, allowPending = false }: { children: (access: BillingAccess) => ReactNode; allowPending?: boolean }) {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.BILLING_VIEW)) {
    return (
      <Alert tone="info" title="Billing">
        Your role cannot view billing.
      </Alert>
    );
  }
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Billing cannot be viewed or changed while a mess is suspended.
      </Alert>
    );
  }
  if (messStatus !== "ACTIVE" && !allowPending) {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Student billing starts once the mess is approved. You can already set up the billing policy, plans and items.
      </Alert>
    );
  }
  return <>{children({ messId, mayManage: can(role, PERMISSIONS.BILLING_MANAGE), mayRecord: can(role, PERMISSIONS.PAYMENTS_RECORD) })}</>;
}

export function Failed({ error, retry, title }: { error: unknown; retry?: () => void; title: string }) {
  const failure = describeBillingError(error);
  return (
    <div className="space-y-3">
      <Alert tone="error" title={title}>
        {failure.message}
        {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
      </Alert>
      {retry ? <Button onClick={retry}>Try again</Button> : null}
    </div>
  );
}

/** The server's refusal inside a dialog or form. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const failure = describeBillingError(error);
  return (
    <Alert tone="error" className="mt-4">
      {failure.message}
      {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
    </Alert>
  );
}

/** An amount from the server. `signed`: + owes more / − credit (ledger entries). */
export function Amount({ paise, signed = false, className = "" }: { paise: number; signed?: boolean; className?: string }) {
  const tone = signed ? (paise > 0 ? "text-charcoal" : paise < 0 ? "text-success-700" : "text-slate-600") : "";
  return <span className={`font-mono tabular-nums ${tone} ${className}`}>{signed ? formatSigned(paise) : formatPaise(paise)}</span>;
}

/** A balance with its meaning: due (owes), credit (paid ahead) or settled. */
export function Balance({ paise }: { paise: number }) {
  const b = describeBalance(paise);
  const tone: BadgeTone = b.tone === "due" ? "warning" : b.tone === "credit" ? "success" : "neutral";
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono tabular-nums font-semibold">{b.amount}</span>
      <Badge tone={tone}>{b.label}</Badge>
    </span>
  );
}

export const ENTRY_LABEL: Record<LedgerEntryType, string> = {
  PLAN_FEE: "Plan fee",
  FEE_PRORATION: "Fee proration",
  SKIP_CREDIT: "Skip credit",
  CLOSURE_CREDIT: "Closure credit",
  ADDON_CHARGE: "Add-on charge",
  REDUCTION_CREDIT: "Reduction credit",
  PAYMENT: "Payment",
  REFUND: "Refund",
  ADJUSTMENT: "Adjustment",
  REVERSAL: "Reversal",
};

export const ADJUSTMENT_LABEL: Record<MealAdjustmentKind, string> = {
  SKIP: "Skip",
  EXTRA_ITEM: "Extra item",
  ITEM_REDUCTION: "Item reduction",
  EXTRA_MEAL: "Extra meal",
  GUEST_MEAL: "Guest meal",
};

/** What each kind does to the bill (the server's approved rules, worded for the messwala). */
export const ADJUSTMENT_RULE: Record<MealAdjustmentKind, string> = {
  SKIP: "Credits part of the meal's plan rate at month close — only if the meal is not collected. Must be recorded before the cutoff (later needs an override reason).",
  EXTRA_ITEM: "Charged at the item's price unless cancelled before the cutoff — even if the meal is not served or collected. A late cancellation keeps the charge.",
  ITEM_REDUCTION: "Credited at the item's reduction credit, only if the meal is collected.",
  EXTRA_MEAL: "For a meal outside the student's plan. Charged unless cancelled before the cutoff — even if not collected. Lets the student get a meal pass.",
  GUEST_MEAL: "Recorded after the meal has been served. Always charged; cannot be cancelled.",
};

export function StatCard({ label, children, hint, tone = "plain" }: { label: string; children: ReactNode; hint?: ReactNode; tone?: "plain" | "pending" }) {
  return (
    <div className={`${cardClass} p-4 hover:shadow-raised ${tone === "pending" ? "border-dashed bg-canvas" : ""}`}>
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <div className="mt-1.5 text-xl font-semibold text-charcoal">{children}</div>
      {hint ? <div className="mt-1 text-xs text-slate-500">{hint}</div> : null}
    </div>
  );
}

export function Section({ title, children, actions, id }: { title: string; children: ReactNode; actions?: ReactNode; id?: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={id ?? headingId} className={`${cardClass} p-4 sm:p-5`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={id ?? headingId} className="text-base font-semibold">
          {title}
        </h2>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words font-medium">{children}</dd>
    </div>
  );
}

/** A labelled form control with a hint and a field error. */
export function FormField({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null | undefined;
  children: (ids: { id: string; describedBy: string | undefined; invalid: true | undefined }) => ReactNode;
}) {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {children({ id, describedBy, invalid: error ? true : undefined })}
      {hint ? (
        <p id={hintId} className={hintClass}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className={fieldErrorClass}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput({ label, value, onChange, hint, error, type = "text", inputMode, placeholder }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  error?: string | null | undefined;
  type?: "text" | "date" | "month" | "number" | "datetime-local";
  inputMode?: "decimal" | "numeric" | "text";
  placeholder?: string;
}) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {({ id, describedBy, invalid }) =>
        type === "date" || type === "month" ? (
          <DateInput id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy} className={inputClass} />
        ) : (
        <input
          id={id}
          type={type}
          value={value}
          inputMode={inputMode}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className={inputClass}
        />
        )
      }
    </FormField>
  );
}

export function TextArea({ label, value, onChange, hint, error, maxLength = 300 }: { label: string; value: string; onChange: (v: string) => void; hint?: ReactNode; error?: string | null | undefined; maxLength?: number }) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {({ id, describedBy, invalid }) => (
        <textarea id={id} rows={3} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy} className={textareaClass} />
      )}
    </FormField>
  );
}

export function Select({ label, value, onChange, options, hint, error }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  hint?: ReactNode;
  error?: string | null | undefined;
}) {
  return (
    <FormField label={label} hint={hint} error={error}>
      {({ id, describedBy, invalid }) => (
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy} className={inputClass}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

/** A form in a dialog: content, the server's refusal, Cancel and the main action. */
export function FormDialog({
  title,
  onClose,
  pending,
  error,
  submitLabel,
  onSubmit,
  children,
  tone = "primary",
  submitDisabled = false,
}: {
  title: string;
  onClose: () => void;
  pending: boolean;
  error: unknown;
  submitLabel: string;
  onSubmit: () => void;
  children: ReactNode;
  tone?: "primary" | "danger";
  submitDisabled?: boolean;
}) {
  return (
    <Modal title={title} onClose={onClose} busy={pending}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) onSubmit();
        }}
      >
        <div className="space-y-4 text-sm text-slate-700">{children}</div>
        <ErrorNote error={error} />
        <div className="mt-6 flex items-center justify-end gap-2">
          <CancelButton onClick={onClose} disabled={pending} />
          <Button type="submit" variant={tone} loading={pending} disabled={submitDisabled}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** "Mon, 7 Dec 2026" for a mess calendar date. */
export function formatDay(date: string, style: "long" | "short" = "long"): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(style === "long" ? { year: "numeric" } : {}) });
}

/** "December 2026" for "2026-12". */
export function formatMonth(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** An instant in the mess's time zone: "7 Dec 2026, 12:41". */
export function formatInstantIn(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const weekdaysLabel = (days: number[]) => (days.length === 7 ? "Every day" : days.map((d) => WEEKDAY_NAMES[d - 1]).join(", "));
