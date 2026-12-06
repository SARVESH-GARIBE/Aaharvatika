import { MENU_LIMITS, PERMISSIONS, type WithdrawResponse } from "@aaharvatika/shared";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { formatMenuDate, timeOn } from "../../features/menu-days/day-state";
import { menusPath } from "../../features/menu-days/paths";
import { mealHistoryPath, publicationPath, publicationsPath } from "../../features/publishing/paths";
import { closureText } from "../../features/publishing/PreviewView";
import { describePublishError } from "../../features/publishing/publish-errors";
import { CHANGE_NOTE_MAX, checkWithdrawRange, initialRange, nameOf, SKIP_TEXT, type RangeErrors } from "../../features/publishing/publish-state";
import { useAllMealTypes, usePublishedMenus, usePublishingActions } from "../../features/publishing/publishing.queries";
import { useMess } from "../../routes/mess-context";
import { GuardedNavLink, useUnsavedChanges } from "../../routes/unsaved-changes";
import { inputClass, linkClass, textareaClass } from "../../components/ui/styles";

const field = inputClass;
const link = linkClass;

export function WithdrawPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be withdrawn while a mess is suspended.
      </Alert>
    );
  }
  if (messStatus !== "ACTIVE") {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Nothing can be published or withdrawn until the mess is approved.
      </Alert>
    );
  }
  return <Withdraw messId={messId} />;
}

function Withdraw({ messId }: { messId: string }) {
  const [params] = useSearchParams();
  const types = useAllMealTypes(messId);
  if (types.isPending) return <ListSkeleton label="Loading…" rows={3} />;
  if (types.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load">
          {describePublishError(types.error).message}
        </Alert>
        <Button onClick={() => void types.refetch()}>Try again</Button>
      </div>
    );
  }
  const names = new Map(types.data.items.map((t) => [t.id, t.name] as const));
  return <WithdrawForm messId={messId} initial={initialRange(params, types.data.businessDate)} names={names} timeZone={types.data.timeZone} />;
}

interface FormProps {
  messId: string;
  initial: { from: string; to: string };
  names: Map<string, string>;
  timeZone: string;
}

function WithdrawForm({ messId, initial, names, timeZone }: FormProps) {
  const actions = usePublishingActions(messId);
  const toast = useToast();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<RangeErrors>({});
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<WithdrawResponse | null>(null);

  const dirty = note.trim() !== "";
  useUnsavedChanges(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // What is published now in the chosen range (the read allows 31 days). It only informs; the server decides.
  const rangeProblem = checkWithdrawRange({ from, to });
  const readable = rangeProblem === null && daysBetween(from, to) <= MENU_LIMITS.readRangeDays;
  const published = usePublishedMenus(messId, readable ? { from, to } : null);
  const publishedMeals = published.data?.days.flatMap((d) => d.meals.map((m) => ({ ...m, date: d.date, closure: d.closure }))) ?? [];

  const edit = (apply: () => void) => {
    apply();
    setResult(null);
    setErrors({});
  };

  const onAsk = () => {
    const problem = checkWithdrawRange({ from, to });
    if (problem) {
      setErrors(problem);
      return;
    }
    setErrors({});
    setConfirming(true);
  };

  const onWithdraw = () =>
    actions.withdraw.mutate(
      { from, to, changeNote: note.trim() === "" ? null : note.trim() },
      {
        onSuccess: (response) => {
          setResult(response);
          setConfirming(false);
          setNote("");
          toast.show("success", response.withdrawn.length > 0 ? "Menus withdrawn." : "Nothing needed withdrawing.");
        },
      },
    );

  return (
    <div className="space-y-5">
      <nav aria-label="Publishing" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <GuardedNavLink to={menusPath(messId)} className={link}>
          ← Menu calendar
        </GuardedNavLink>
        <GuardedNavLink to={publicationsPath(messId)} className={`${link} ml-auto`}>
          Publication history
        </GuardedNavLink>
      </nav>

      <PageHeader title="Withdraw published menus" description={<>Withdrawing takes published menus back for a range of dates. Each meal gets a new "withdrawn" version; earlier versions stay in the history. Meals that are already final (30 minutes before service) are never changed.</>} />

      <form
        aria-label="What to withdraw"
        noValidate
        className="grid gap-4 rounded-lg border border-line bg-white shadow-card p-5 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          onAsk();
        }}
      >
        <div>
          <label htmlFor="withdraw-from" className="mb-1.5 block text-sm font-medium text-charcoal">
            From
          </label>
          <input id="withdraw-from" type="date" value={from} onChange={(e) => edit(() => setFrom(e.target.value))} className={field} aria-invalid={errors.from ? true : undefined} />
          {errors.from ? <p className="mt-1 text-sm text-red-700">{errors.from}</p> : null}
        </div>
        <div>
          <label htmlFor="withdraw-to" className="mb-1.5 block text-sm font-medium text-charcoal">
            To
          </label>
          <input id="withdraw-to" type="date" value={to} onChange={(e) => edit(() => setTo(e.target.value))} className={field} aria-invalid={errors.to ? true : undefined} />
          {errors.to ? <p className="mt-1 text-sm text-red-700">{errors.to}</p> : null}
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="withdraw-note" className="mb-1.5 block text-sm font-medium text-charcoal">
            Change note (optional)
          </label>
          <textarea id="withdraw-note" rows={2} maxLength={CHANGE_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className={textareaClass} />
          <p className="mt-1.5 text-xs text-slate-600">Why the menus are withdrawn, e.g. "Mess closed for repairs". Shown in the history.</p>
        </div>
        <div className="sm:col-span-2">
          <Button type="submit" variant="danger">
            Withdraw menus…
          </Button>
        </div>
      </form>

      {result ? <WithdrawResult messId={messId} result={result} names={names} /> : null}

      <section aria-labelledby="published-heading" className="space-y-2">
        <h2 id="published-heading" className="text-lg font-semibold">
          Published now in this range
        </h2>
        <p className="text-sm text-slate-600">
          For information only. This list can show at most {MENU_LIMITS.readRangeDays} days; withdrawing always applies to every date in the range you choose, and the server decides each meal.
        </p>
        {!readable ? (
          <p className="text-sm text-slate-600">
            {rangeProblem
              ? "Choose a valid range to see what is published."
              : `This range is longer than ${MENU_LIMITS.readRangeDays} days, so the list is not shown. Withdrawing still covers every date from ${formatMenuDate(from)} to ${formatMenuDate(to)}.`}
          </p>
        ) : published.isPending ? (
          <ListSkeleton label="Loading published menus…" rows={2} />
        ) : published.isError ? (
          <div className="space-y-2">
            <Alert tone="error">{describePublishError(published.error).message}</Alert>
            <Button onClick={() => void published.refetch()}>Try again</Button>
          </div>
        ) : publishedMeals.length === 0 ? (
          <p className="text-sm text-slate-600">Nothing is published in this range.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-white shadow-card text-sm">
            {publishedMeals.map((m) => (
              <li key={`${m.date}|${m.mealTypeId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                <span className="font-medium">
                  {m.name} · {formatMenuDate(m.date, "short")}
                </span>
                <span className="text-slate-600">version {m.version}</span>
                <span className="text-slate-600">{m.items.map((i) => i.name).join(", ")}</span>
                <span className={`ml-auto text-xs ${m.service.phase === "OPEN" ? "text-slate-600" : "font-medium text-slate-800"}`}>
                  {m.service.phase === "OPEN"
                    ? `Can be withdrawn until ${timeOn(m.service.locksAt, m.date, timeZone)}`
                    : `Final since ${timeOn(m.service.locksAt, m.date, timeZone)}: stays published`}
                </span>
                {m.closure ? <span className="w-full text-xs text-warning-800">{closureText(m.closure)}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirming ? (
        <ConfirmDialog
          title="Withdraw these menus?"
          confirmLabel="Withdraw"
          tone="danger"
          pending={actions.withdraw.isPending}
          error={actions.withdraw.error}
          describe={describePublishError}
          onCancel={() => {
            setConfirming(false);
            actions.withdraw.reset();
          }}
          onConfirm={onWithdraw}
        >
          <p className="font-medium">
            {formatMenuDate(from)} to {formatMenuDate(to)}
          </p>
          <p>Every published meal in these dates that is not yet final is withdrawn: students and kitchen staff will no longer see it. Final meals stay as they are.</p>
          {note.trim() ? <p>Change note: {note.trim()}</p> : null}
          <p>This cannot be undone, but you can publish menus for these dates again afterwards.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

function WithdrawResult({ messId, result, names }: { messId: string; result: WithdrawResponse; names: Map<string, string> }) {
  const notPublished = result.skipped.filter((s) => s.reason === "NOT_PUBLISHED").length;
  const locked = result.skipped.filter((s) => s.reason === "LOCKED");
  return (
    <section aria-labelledby="withdraw-result-heading" className="animate-fade-in space-y-3 rounded-lg border border-success-200 bg-success-50 p-5 text-sm text-success-900">
      <h2 id="withdraw-result-heading" className="text-lg font-semibold text-success-900">
        {result.withdrawn.length > 0 ? `Withdrew ${result.withdrawn.length} ${result.withdrawn.length === 1 ? "meal" : "meals"}` : "Nothing was withdrawn"}
      </h2>
      {result.withdrawn.length > 0 ? (
        <ul className="list-disc pl-5">
          {result.withdrawn.map((w) => (
            <li key={`${w.date}|${w.mealTypeId}`}>
              <GuardedNavLink to={mealHistoryPath(messId, w.date, w.mealTypeId, w.version)} className={link}>
                {nameOf(names, w.mealTypeId)} · {formatMenuDate(w.date, "short")} · version {w.version} (withdrawn)
              </GuardedNavLink>
            </li>
          ))}
        </ul>
      ) : null}
      {locked.length > 0 ? (
        <div>
          <h3 className="font-medium">Not withdrawn: already final</h3>
          <ul className="list-disc pl-5">
            {locked.map((s) => (
              <li key={`${s.date}|${s.mealTypeId}`}>
                {nameOf(names, s.mealTypeId)} · {formatMenuDate(s.date, "short")}: {SKIP_TEXT[s.reason]}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {notPublished > 0 ? <p>{notPublished === 1 ? "1 meal had" : `${notPublished} meals had`} nothing published.</p> : null}
      {result.publicationId ? (
        <GuardedNavLink to={publicationPath(messId, result.publicationId)} className={link}>
          View this withdrawal
        </GuardedNavLink>
      ) : null}
    </section>
  );
}
