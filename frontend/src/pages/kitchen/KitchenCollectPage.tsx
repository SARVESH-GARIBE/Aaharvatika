import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { AlertIcon, CheckIcon, ScanIcon, WarningIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { fieldErrorClass, hintClass, inputClass, linkClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { isDemo } from "../../features/demo/demo-mode";
import { kitchenRefusal } from "../../features/kitchen/kitchen-refusals";
import { Pill } from "../../features/billing/look";
import { formatMenuDate, formatTimeIn } from "../../features/menu-days/day-state";
import { useKitchenToday } from "../../features/today/today.queries";
import { useCollectMeal, useKitchenCollectionSummary } from "../../features/meals/meals.queries";
import { CameraScanner } from "../../features/meals/CameraScanner";
import {
  checkToken,
  collectedOutcome,
  describeScanError,
  isRepeatScan,
  notAPassOutcome,
  type LastScan,
  type ScanOutcome,
} from "../../features/meals/scan-state";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/**
 * Meal collection for kitchen staff: scan (or type) a student's meal pass, see the server's answer, and the
 * day's counts. Built for a tablet at the counter: one large field that stays focused, so a scanner that types
 * the code and presses Enter records one student after another. The kitchen sees only the student's display
 * name on a successful scan, and counts (never a list of who collected).
 */
export function KitchenCollectPage() {
  const summary = useKitchenCollectionSummary();
  const isMesswala = (useMe().data?.memberships ?? []).some((m) => m.role === "MESSWALA");
  const refusal = summary.isError ? kitchenRefusal(summary.error) : null;

  if (refusal) {
    return (
      <div className="space-y-3">
        <Alert tone={refusal.code === "NOT_FOUND" ? "info" : "warning"} title={refusal.title}>
          {refusal.text}
        </Alert>
        {isMesswala ? (
          <Link to="/" className={linkClass}>
            Go to the Messwala Panel
          </Link>
        ) : null}
      </div>
    );
  }

  return <CollectScreen summary={summary} />;
}

interface CounterScan {
  id: number;
  tone: ScanOutcome["tone"];
  label: string;
  at: string;
}

/** The meal at the counter now: the one being served, else the next one still to come. */
function currentMeal(today: TodayResponse | undefined): TodayMealView | undefined {
  const live = (today?.meals ?? []).filter((m) => !m.closed && m.service);
  return live.find((m) => m.service?.phase === "IN_SERVICE") ?? live.find((m) => m.service?.phase !== "ENDED");
}

function CollectScreen({ summary }: { summary: ReturnType<typeof useKitchenCollectionSummary> }) {
  const today = useKitchenToday();
  const timeZone = summary.data?.timeZone ?? today.data?.timeZone;
  const meal = currentMeal(today.data);
  // This counter's own scans, kept only while the page is open (the server keeps the real record).
  const [scans, setScans] = useState<CounterScan[]>([]);
  const nextId = useRef(0);
  const record = (o: ScanOutcome) => {
    const at = timeZone ? formatTimeIn(new Date().toISOString(), timeZone) : new Date().toTimeString().slice(0, 5);
    setScans((cur) => [{ id: nextId.current++, tone: o.tone, label: o.studentName ?? o.title, at }, ...cur].slice(0, 6));
  };
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <p className="text-[0.8125rem] font-semibold text-brand-700">Each pass serves one meal, once</p>
          <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">Collect meals</h1>
        </div>
        {meal && timeZone ? (
          <Pill tone={meal.service?.phase === "IN_SERVICE" ? "leaf" : "amber"} className="px-3.5 py-1.5 text-sm">
            {meal.service?.phase === "IN_SERVICE" ? `Serving now · ${meal.name}` : `Next · ${meal.name} at ${formatTimeIn(meal.service!.startsAt, timeZone)}`}
          </Pill>
        ) : null}
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <ScanPanel timeZone={timeZone} onOutcome={record} />
        <aside className="min-w-0 space-y-5">
          {meal ? <SoFar meal={meal} collected={summary.data?.meals.find((m) => m.mealTypeId === meal.mealTypeId)?.collected ?? meal.counts.collected} /> : null}
          <SummaryPanel summary={summary} />
          <LastScans scans={scans} />
        </aside>
      </div>
    </div>
  );
}

function ScanPanel({ timeZone, onOutcome }: { timeZone: string | undefined; onOutcome: (o: ScanOutcome) => void }) {
  const collect = useCollectMeal();
  const [value, setValue] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [repeated, setRepeated] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const last = useRef<LastScan | null>(null);
  // Set synchronously, so a second Enter in the same moment cannot start a second request.
  const inFlight = useRef(false);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  // After a camera read the field is not refocused: on a phone that would open the keyboard over the camera.
  const fromCamera = useRef(false);
  const ready = () => {
    if (!fromCamera.current) input.current?.focus();
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    fromCamera.current = false;
    send(value);
  }

  /** One path for the scanner, the typed field and the camera. */
  function send(raw: string) {
    if (inFlight.current) return; // keep the typed code: it can be sent once this scan is answered
    const check = checkToken(raw);
    if (!check.ok) {
      if (check.reason === "EMPTY") {
        setFieldError("Scan the student's meal pass, or type its code.");
      } else {
        setFieldError(null);
        setRepeated(false);
        setOutcome(notAPassOutcome());
        onOutcome(notAPassOutcome());
        setValue("");
      }
      ready();
      return;
    }
    const now = Date.now();
    setValue("");
    setFieldError(null);
    if (isRepeatScan(check.token, last.current, now)) {
      setRepeated(true);
      ready();
      return;
    }
    last.current = { token: check.token, at: now };
    inFlight.current = true;
    setRepeated(false);
    setOutcome(null);
    collect.mutate(check.token, {
      onSuccess: (res) => {
        const o = collectedOutcome(res, timeZone);
        setOutcome(o);
        onOutcome(o);
      },
      onError: (error) => {
        // No answer at all: the same pass must be scannable again straight away to find out what happened.
        if (error instanceof ApiError && error.code === "NETWORK_ERROR") last.current = null;
        const o = describeScanError(error, timeZone);
        setOutcome(o);
        onOutcome(o);
      },
      onSettled: () => {
        inFlight.current = false;
        ready();
      },
    });
  }

  return (
    <section aria-label="Scan a meal pass" className="space-y-5 rounded-[1.75rem] border border-[#efe6da] bg-white p-5 sm:p-7">
      <div role="status" aria-live="polite" aria-label="Scan result">
        {collect.isPending ? (
          <p className="grid min-h-[9.5rem] place-items-center rounded-[1.5rem] border border-[#efe6da] bg-cream px-5 text-center text-base text-[#5b524a]">Checking the pass…</p>
        ) : outcome ? (
          <ResultCard outcome={outcome} repeated={repeated} />
        ) : repeated ? (
          <p className="grid min-h-[9.5rem] place-items-center rounded-[1.5rem] border border-[#efe6da] bg-cream px-5 text-center text-base text-[#5b524a]">That pass was just scanned, so it was not sent again.</p>
        ) : (
          <div className="flex min-h-[9.5rem] flex-col items-center justify-center gap-2 rounded-[1.5rem] border-2 border-dashed border-[#e4d8c8] px-5 text-center">
            <ScanIcon className="size-8 text-[#b9ad9f]" />
            <p className="text-base font-medium text-[#5b524a]">Ready for the next pass.</p>
          </div>
        )}
      </div>

      <form noValidate onSubmit={submit} className="space-y-1.5">
        <label htmlFor={inputId} className="text-[0.8125rem] font-semibold text-[#5b524a]">
          Meal pass code
        </label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            id={inputId}
            ref={input}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (fieldError) setFieldError(null);
            }}
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            placeholder="AHV1.…"
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
            className={`${inputClass} min-h-16 rounded-2xl font-mono text-xl`}
          />
          <Button type="submit" variant="primary" loading={collect.isPending} className="min-h-16 rounded-2xl px-10 text-lg">
            {collect.isPending ? "Checking…" : "Record"}
          </Button>
        </div>
        <p id={hintId} className={hintClass}>
          A scanner that types the code and presses Enter records it straight away. The field is ready again after each scan. Without a scanner, use the camera below.
        </p>
        {fieldError ? (
          <p id={errorId} className={fieldErrorClass}>
            {fieldError}
          </p>
        ) : null}
      </form>

      <CameraScanner
        paused={collect.isPending}
        onCode={(code) => {
          fromCamera.current = true;
          send(code);
        }}
      />

      {isDemo() ? (
        <Button
          onClick={() =>
            void import("../../features/demo/demo-server").then(({ nextDemoPass }) => {
              const token = nextDemoPass();
              if (!token) return setFieldError("Demo: every student has already collected this meal.");
              fromCamera.current = true;
              send(token);
            })
          }
        >
          Simulate a scan (demo)
        </Button>
      ) : null}

    </section>
  );
}

const RESULT_TONES = {
  success: { box: "border-[#cfe2ca] bg-[#e3efe0]", title: "text-leaf-dark", icon: "bg-leaf text-white", Icon: CheckIcon },
  warning: { box: "border-[#f0dfbd] bg-[#fdf6e9]", title: "text-[#845a15]", icon: "bg-[#b9822a] text-white", Icon: WarningIcon },
  error: { box: "border-brand-100 bg-brand-50", title: "text-brand-700", icon: "bg-brand-600 text-white", Icon: AlertIcon },
} as const;

function ResultCard({ outcome, repeated }: { outcome: ScanOutcome; repeated: boolean }) {
  const tone = RESULT_TONES[outcome.tone];
  return (
    <div data-tone={outcome.tone} className={`flex min-h-[9.5rem] items-center gap-5 rounded-[1.5rem] border px-6 py-5 ${tone.box}`}>
      <span aria-hidden="true" className={`grid size-16 shrink-0 place-items-center rounded-full ${tone.icon}`}>
        <tone.Icon className="size-8" />
      </span>
      <div className="min-w-0 space-y-1">
        <p className={`text-sm font-semibold uppercase tracking-wide ${tone.title}`}>{outcome.title}</p>
        {outcome.studentName !== undefined ? <p className="break-words font-display text-[2rem] leading-tight font-semibold text-charcoal">{outcome.studentName}</p> : null}
        <p className="text-base text-charcoal">{outcome.text}</p>
        {repeated ? <p className="text-sm text-[#5b524a]">That pass was just scanned again, so it was not sent twice.</p> : null}
      </div>
    </div>
  );
}

function SoFar({ meal, collected }: { meal: TodayMealView; collected: number }) {
  const total = meal.counts.expectedTotal;
  const progress = total > 0 ? Math.min(100, Math.round((collected / total) * 100)) : 0;
  return (
    <section aria-label={`${meal.name} so far`} className="rounded-[1.75rem] border border-[#efe6da] bg-white px-5.5 py-5">
      <h2 className="text-[0.8125rem] font-semibold text-[#5b524a]">{meal.name} so far</h2>
      <p className="mt-1 text-sm text-[#5b524a]">
        <span className="font-display text-[2.5rem] leading-none font-semibold tabular-nums text-charcoal">{collected}</span> of {total} plates
      </p>
      <div aria-hidden="true" className="mt-3 h-2.5 overflow-hidden rounded-full bg-[#f3ece2]">
        <div className="h-full rounded-full bg-leaf" style={{ width: `${progress}%` }} />
      </div>
      <p className="mt-2 text-xs text-[#6b6158]">{`${Math.max(0, total - collected)} still to come`}</p>
    </section>
  );
}

const SCAN_DOT = { success: "bg-leaf", warning: "bg-[#d39a3a]", error: "bg-brand-600" } as const;

function LastScans({ scans }: { scans: CounterScan[] }) {
  return (
    <section aria-labelledby="last-scans" className="rounded-[1.75rem] border border-[#f3ece2] bg-cream px-5.5 py-5">
      <h2 id="last-scans" className="font-display text-lg font-semibold text-charcoal">
        Last scans at this counter
      </h2>
      {scans.length === 0 ? (
        <p className="mt-2 text-sm text-[#6b6158]">Scans from this screen show here.</p>
      ) : (
        <ul aria-label="Last scans" className="mt-2">
          {scans.map((x) => (
            <li key={x.id} className="flex items-center gap-3 border-b border-[#efe6da] py-2 text-sm last:border-0">
              <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${SCAN_DOT[x.tone]}`} />
              <span className="min-w-0 flex-1 truncate text-charcoal">{x.label}</span>
              <span className="tabular-nums text-xs text-[#6b6158]">{x.at}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SummaryPanel({ summary }: { summary: ReturnType<typeof useKitchenCollectionSummary> }) {
  return (
    <section aria-labelledby="summary-heading" className="space-y-4 rounded-[1.75rem] border border-[#efe6da] bg-white px-5.5 py-5">
      <div className="space-y-0.5">
        <h2 id="summary-heading" className="font-display text-xl font-semibold text-charcoal">
          Today's collections
        </h2>
        <p className="text-xs text-slate-600">{summary.data ? `${formatMenuDate(summary.data.date)} · updates every 30 seconds` : "Counts per published meal"}</p>
      </div>
      {summary.isPending ? (
        <ListSkeleton label="Loading today's counts…" rows={2} />
      ) : summary.isError ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load the counts">
            {describeError(summary.error).message} Scanning still works.
          </Alert>
          <Button size="sm" onClick={() => void summary.refetch()}>
            Try again
          </Button>
        </div>
      ) : summary.data.meals.length === 0 ? (
        <p className="rounded-2xl bg-cream px-4 py-5 text-center text-sm text-[#5b524a]">No meals are published for today.</p>
      ) : (
        <>
          <ul aria-label="Collections per meal" className="divide-y divide-[#f3ece2] overflow-hidden rounded-2xl border border-[#efe6da]">
            {summary.data.meals.map((m) => (
              <li
                key={m.mealTypeId}
                aria-label={`${m.name}: ${m.collected} collected${m.closed ? ", closed" : ""}`}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <span className="flex items-center gap-2 font-medium text-charcoal">
                  {m.name}
                  {m.closed ? <Pill tone="stone">Closed — no service</Pill> : null}
                </span>
                <span className="font-display text-2xl font-semibold tabular-nums text-charcoal">{m.collected}</span>
              </li>
            ))}
          </ul>
          <p className="flex justify-between px-1 text-sm text-slate-600">
            <span>Total today</span>
            <span className="font-semibold tabular-nums text-charcoal">{summary.data.meals.reduce((n, m) => n + m.collected, 0)}</span>
          </p>
        </>
      )}
    </section>
  );
}
