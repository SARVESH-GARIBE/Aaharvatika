import { PERMISSIONS, type DatedClosureKind, type MealClosureView, type MealTypeResponse, type WeeklyOffView } from "@aaharvatika/shared";
import { useState, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { FormDialog, Section, Select, TextInput } from "../../features/billing/ui";
import { useClosureActions, useClosures } from "../../features/closures/closures.queries";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { useAllMealTypes } from "../../features/publishing/publishing.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const KIND_LABEL: Record<DatedClosureKind, string> = { HOLIDAY: "Holiday", EMERGENCY: "Emergency" };
const KIND_TONE: Record<DatedClosureKind, BadgeTone> = { HOLIDAY: "info", EMERGENCY: "danger" };
/** What each kind means for the bill, in the words the messwala sees before saving (approved decisions A–C). */
export const BILLING_NOTE: Record<DatedClosureKind | "WEEKLY_OFF", string> = {
  HOLIDAY: "Students on a plan get the usual closure credit for the closed meals. Extra items or meals ordered for them are not charged.",
  WEEKLY_OFF: "Students on a plan get the usual closure credit for the closed meals. Extra items or meals ordered for them are not charged.",
  EMERGENCY: "No closure credit is given to anyone, whether or not they had collected. Extra items or meals that were not delivered are not charged; delivered ones stay charged.",
};

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const f = describeError(error);
  return (
    <Alert tone="error" className="mt-3">
      {f.message}
      {f.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {f.requestId}</span> : null}
    </Alert>
  );
}

/**
 * Closures and holidays (messwala only). Plan a holiday, record an emergency closure (today or, while the month's
 * bill is still open, an earlier day), or set a weekly off. Closed meals are never published, no meal pass is issued
 * for them, and the kitchen sees them as closed. Nothing is deleted: a closure is lifted and a weekly off ended.
 */
export function ClosuresPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) {
    return (
      <Alert tone="info" title="Closures and holidays">
        Your role cannot manage closures.
      </Alert>
    );
  }
  if (membership.messStatus === "SUSPENDED") {
    return (
      <Alert tone="error" title="Mess suspended">
        This mess has been suspended.
      </Alert>
    );
  }
  return <Closures messId={membership.messId} />;
}

type Dialog = { kind: "closure" } | { kind: "lift"; closure: MealClosureView } | { kind: "weekly" } | { kind: "end"; weeklyOff: WeeklyOffView };

function Closures({ messId }: { messId: string }) {
  const list = useClosures(messId);
  const types = useAllMealTypes(messId);
  const actions = useClosureActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const done = (message: string) => {
    setDialog(null);
    toast.show("success", message);
  };
  const activeTypes = (types.data?.items ?? []).filter((t) => !t.archived);
  const today = list.data?.businessDate ?? "";
  const upcoming = (list.data?.closures ?? []).filter((c) => c.date >= today);
  const past = (list.data?.closures ?? []).filter((c) => c.date < today).reverse();

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Mess"
        title="Closures and holidays"
        description="Close the mess for a whole day or for selected meals. Closed meals are not published, no meal pass is issued for them, and the kitchen sees them as closed."
        actions={
          <>
            <Button onClick={() => (actions.createWeeklyOff.reset(), setDialog({ kind: "weekly" }))}>Add weekly off</Button>
            <Button variant="primary" onClick={() => (actions.create.reset(), setDialog({ kind: "closure" }))}>
              Close a day or meal
            </Button>
          </>
        }
      />
      {list.isPending ? (
        <ListSkeleton label="Loading closures…" rows={3} />
      ) : list.isError ? (
        <>
          <ErrorNote error={list.error} />
          <Button onClick={() => void list.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <Section title="Upcoming and today">
            <ClosureList items={upcoming} empty="No closures planned." onLift={(c) => (actions.lift.reset(), setDialog({ kind: "lift", closure: c }))} today={today} />
          </Section>
          <Section title="Weekly offs">
            {list.data.weeklyOffs.length === 0 ? (
              <EmptyState title="No weekly offs" />
            ) : (
              <ul aria-label="Weekly offs" className="divide-y divide-line rounded-lg border border-line bg-white">
                {list.data.weeklyOffs.map((w) => {
                  const ended = w.effectiveUntil !== null;
                  return (
                    <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-sm">
                      <span className="font-semibold">Every {WEEKDAYS[w.weekday - 1]}</span>
                      <span>{w.mealName ?? "Whole day"}</span>
                      <span className="text-slate-600">
                        from {formatMenuDate(w.effectiveFrom, "short")}
                        {ended ? ` until ${formatMenuDate(w.effectiveUntil!, "short")}` : ""}
                      </span>
                      <span className="text-slate-600">— {w.reason}</span>
                      {ended ? <Badge tone="neutral">Ended</Badge> : null}
                      {!ended ? (
                        <span className="ml-auto">
                          <Button size="xs" onClick={() => (actions.endWeeklyOff.reset(), setDialog({ kind: "end", weeklyOff: w }))}>
                            End…
                          </Button>
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
          <Section title="Past 31 days">
            <ClosureList items={past} empty="No closures in the past 31 days." onLift={(c) => (actions.lift.reset(), setDialog({ kind: "lift", closure: c }))} today={today} />
          </Section>
        </>
      )}

      {dialog?.kind === "closure" && list.data ? (
        <ClosureDialog
          today={list.data.businessDate}
          mealTypes={activeTypes}
          pending={actions.create.isPending}
          error={actions.create.error}
          onClose={() => setDialog(null)}
          onSave={(body) => actions.create.mutate(body, { onSuccess: () => done("Closure recorded.") })}
        />
      ) : null}
      {dialog?.kind === "lift" ? (
        <ReasonDialog
          title={`Reopen ${dialog.closure.mealName ?? "the whole day"} on ${formatMenuDate(dialog.closure.date, "short")}?`}
          submitLabel="Lift closure"
          pending={actions.lift.isPending}
          error={actions.lift.error}
          onClose={() => setDialog(null)}
          onSave={(reason) => actions.lift.mutate({ id: dialog.closure.id, reason }, { onSuccess: () => done("Closure lifted.") })}
        >
          <p>The meal is open again: it can be published and served. The closure stays in the history with your reason.</p>
        </ReasonDialog>
      ) : null}
      {dialog?.kind === "weekly" && list.data ? (
        <WeeklyOffDialog
          today={list.data.businessDate}
          mealTypes={activeTypes}
          pending={actions.createWeeklyOff.isPending}
          error={actions.createWeeklyOff.error}
          onClose={() => setDialog(null)}
          onSave={(body) => actions.createWeeklyOff.mutate(body, { onSuccess: () => done("Weekly off added.") })}
        />
      ) : null}
      {dialog?.kind === "end" && list.data ? (
        <EndWeeklyOffDialog
          weeklyOff={dialog.weeklyOff}
          today={list.data.businessDate}
          pending={actions.endWeeklyOff.isPending}
          error={actions.endWeeklyOff.error}
          onClose={() => setDialog(null)}
          onSave={(effectiveUntil) => actions.endWeeklyOff.mutate({ id: dialog.weeklyOff.id, effectiveUntil }, { onSuccess: () => done("Weekly off ended.") })}
        />
      ) : null}
    </div>
  );
}

function ClosureList({ items, empty, onLift, today }: { items: MealClosureView[]; empty: string; onLift: (c: MealClosureView) => void; today: string }) {
  if (items.length === 0) return <EmptyState title={empty} />;
  return (
    <ul aria-label="Closures" className="divide-y divide-line rounded-lg border border-line bg-white">
      {items.map((c) => (
        <li key={c.id} aria-label={`${formatMenuDate(c.date, "short")}, ${c.mealName ?? "whole day"}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-sm">
          <span className="font-semibold">{formatMenuDate(c.date, "short")}</span>
          <span>{c.mealName ?? "Whole day"}</span>
          <Badge tone={KIND_TONE[c.kind]}>{KIND_LABEL[c.kind]}</Badge>
          {c.backdated ? <Badge tone="warning">Recorded later</Badge> : null}
          {c.lifted ? <Badge tone="neutral">Lifted</Badge> : null}
          <span className="text-slate-600">— {c.reason}</span>
          <span className="w-full text-xs text-slate-600">
            By {c.createdByName}
            {c.lifted ? ` · lifted by ${c.lifted.byName}: ${c.lifted.reason}` : ""}
          </span>
          {!c.lifted && c.date >= addDays(today, -62) ? (
            <span className="ml-auto">
              <Button size="xs" variant="ghost" onClick={() => onLift(c)}>
                Lift…
              </Button>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function MealPicker({ mealTypes, wholeDay, setWholeDay, chosen, setChosen }: {
  mealTypes: MealTypeResponse[];
  wholeDay: boolean;
  setWholeDay: (v: boolean) => void;
  chosen: string[];
  setChosen: (v: string[]) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-charcoal">Meals</legend>
      <label className="flex items-center gap-2">
        <input type="radio" name="scope" checked={wholeDay} onChange={() => setWholeDay(true)} />
        Whole day
      </label>
      <label className="flex items-center gap-2">
        <input type="radio" name="scope" checked={!wholeDay} onChange={() => setWholeDay(false)} />
        Selected meals
      </label>
      {!wholeDay ? (
        <div className="flex flex-wrap gap-3 pl-6">
          {mealTypes.map((t) => (
            <label key={t.id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={chosen.includes(t.id)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, t.id] : chosen.filter((id) => id !== t.id))}
              />
              {t.name}
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

function ClosureDialog({ today, mealTypes, pending, error, onClose, onSave }: {
  today: string;
  mealTypes: MealTypeResponse[];
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSave: (body: { date: string; kind: DatedClosureKind; wholeDay: boolean; mealTypeIds: string[]; reason: string }) => void;
}) {
  const [kind, setKind] = useState<DatedClosureKind>("HOLIDAY");
  const [date, setDate] = useState(addDays(today, 1));
  const [wholeDay, setWholeDay] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<{ date?: string; reason?: string; meals?: string }>({});
  const changeKind = (k: DatedClosureKind) => {
    setKind(k);
    setDate(k === "EMERGENCY" ? today : addDays(today, 1));
  };
  return (
    <FormDialog
      title="Close a day or meal"
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel="Record closure"
      onSubmit={() => {
        const errors: typeof fieldError = {};
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.date = "Choose a date";
        else if (kind === "EMERGENCY" && date > today) errors.date = "An emergency closure is for today or an earlier day";
        else if (kind === "HOLIDAY" && date < today) errors.date = "A past day can only be recorded as an emergency";
        if (reason.trim().length < 3) errors.reason = "Give a reason (at least 3 characters)";
        if (!wholeDay && chosen.length === 0) errors.meals = "Choose at least one meal";
        setFieldError(errors);
        if (Object.keys(errors).length > 0) return;
        onSave({ date, kind, wholeDay, mealTypeIds: wholeDay ? [] : chosen, reason: reason.trim() });
      }}
    >
      <Select
        label="Kind"
        value={kind}
        onChange={(v) => changeKind(v as DatedClosureKind)}
        options={[
          { value: "HOLIDAY", label: "Holiday (planned, before the menu locks)" },
          { value: "EMERGENCY", label: "Emergency (today, or a past day while its bill is open)" },
        ]}
      />
      <TextInput label="Date" type="date" value={date} onChange={setDate} error={fieldError.date ?? null} />
      <MealPicker mealTypes={mealTypes} wholeDay={wholeDay} setWholeDay={setWholeDay} chosen={chosen} setChosen={setChosen} />
      {fieldError.meals ? <p className="text-sm text-red-700">{fieldError.meals}</p> : null}
      <TextInput label="Reason" value={reason} onChange={setReason} error={fieldError.reason ?? null} />
      <Alert tone="info">{BILLING_NOTE[kind]}</Alert>
      {kind === "EMERGENCY" && date < today ? <p className="text-xs text-slate-600">A past day can be recorded only while that month's billing cycle is open.</p> : null}
    </FormDialog>
  );
}

function WeeklyOffDialog({ today, mealTypes, pending, error, onClose, onSave }: {
  today: string;
  mealTypes: MealTypeResponse[];
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSave: (body: { weekday: number; wholeDay: boolean; mealTypeIds: string[]; effectiveFrom: string; reason: string }) => void;
}) {
  const [weekday, setWeekday] = useState("7");
  const [from, setFrom] = useState(addDays(today, 1));
  const [wholeDay, setWholeDay] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<{ from?: string; reason?: string; meals?: string }>({});
  return (
    <FormDialog
      title="Add a weekly off"
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel="Add weekly off"
      onSubmit={() => {
        const errors: typeof fieldError = {};
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from <= today) errors.from = "Starts tomorrow at the earliest";
        if (reason.trim().length < 3) errors.reason = "Give a reason (at least 3 characters)";
        if (!wholeDay && chosen.length === 0) errors.meals = "Choose at least one meal";
        setFieldError(errors);
        if (Object.keys(errors).length > 0) return;
        onSave({ weekday: Number(weekday), wholeDay, mealTypeIds: wholeDay ? [] : chosen, effectiveFrom: from, reason: reason.trim() });
      }}
    >
      <Select label="Weekday" value={weekday} onChange={setWeekday} options={WEEKDAYS.map((d, i) => ({ value: String(i + 1), label: d }))} />
      <TextInput label="Starting from" type="date" value={from} onChange={setFrom} error={fieldError.from ?? null} />
      <MealPicker mealTypes={mealTypes} wholeDay={wholeDay} setWholeDay={setWholeDay} chosen={chosen} setChosen={setChosen} />
      {fieldError.meals ? <p className="text-sm text-red-700">{fieldError.meals}</p> : null}
      <TextInput label="Reason" value={reason} onChange={setReason} error={fieldError.reason ?? null} />
      <Alert tone="info">{BILLING_NOTE.WEEKLY_OFF}</Alert>
    </FormDialog>
  );
}

function EndWeeklyOffDialog({ weeklyOff, today, pending, error, onClose, onSave }: {
  weeklyOff: WeeklyOffView;
  today: string;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSave: (effectiveUntil: string) => void;
}) {
  const earliest = weeklyOff.effectiveFrom > today ? addDays(weeklyOff.effectiveFrom, -1) : today;
  const [until, setUntil] = useState(earliest);
  const [fieldError, setFieldError] = useState<string | null>(null);
  return (
    <FormDialog
      title={`End the ${WEEKDAYS[weeklyOff.weekday - 1]} weekly off`}
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel="End weekly off"
      onSubmit={() => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < earliest) return setFieldError(`Choose ${formatMenuDate(earliest, "short")} or later`);
        setFieldError(null);
        onSave(until);
      }}
    >
      <TextInput label="Last day it applies" type="date" value={until} onChange={setUntil} error={fieldError} />
      <p className="text-xs text-slate-600">Days up to and including this date stay closed. It cannot be undone; add a new weekly off if needed.</p>
    </FormDialog>
  );
}

function ReasonDialog({ title, submitLabel, pending, error, onClose, onSave, children }: {
  title: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSave: (reason: string) => void;
  children: ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  return (
    <FormDialog
      title={title}
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel={submitLabel}
      onSubmit={() => {
        if (reason.trim().length < 3) return setFieldError("Give a reason (at least 3 characters)");
        setFieldError(null);
        onSave(reason.trim());
      }}
    >
      {children}
      <TextInput label="Reason" value={reason} onChange={setReason} error={fieldError} />
    </FormDialog>
  );
}
