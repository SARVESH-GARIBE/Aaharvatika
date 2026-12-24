import { PERMISSIONS, type MealCollectionView, type MealTypeListResponse, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import { useId, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ArrowLeftIcon, CalendarIcon, CheckIcon, ChevronRightIcon, ClipboardCheckIcon, CloseIcon, RefreshIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { backLinkClass, cardClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { describeCollectionError } from "../../features/meals/collection-errors";
import { useMealCollection, useMealCollections } from "../../features/meals/meals.queries";
import { collectionPath, collectionsPath } from "../../features/meals/paths";
import { VoidCollectionDialog } from "../../features/meals/VoidCollectionDialog";
import { formatMenuDate, formatTimeIn, isMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { mealHistoryPath } from "../../features/publishing/paths";
import { formatInstant } from "../../features/publishing/publish-state";
import { useAllMealTypes } from "../../features/publishing/publishing.queries";
import { avatarTone, initials } from "../../features/students/StudentList";
import { useMessToday } from "../../features/today/today.queries";
import { IMAGES, mealImage, mealPhoto } from "../../lib/images";
import { useMess } from "../../routes/mess-context";
import { DateInput } from "../../components/ui/DateInput";

/** Meal collections need `meals:view` and an ACTIVE mess (the server refuses them otherwise). */
function CollectionsGate({ children }: { children: (messId: string, mayVoid: boolean) => ReactNode }) {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MEALS_VIEW)) {
    return (
      <Alert tone="info" title="Meal collections">
        Your role cannot view meal collections.
      </Alert>
    );
  }
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Meal collections cannot be viewed while a mess is suspended.
      </Alert>
    );
  }
  if (messStatus !== "ACTIVE") {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Meals can be collected once the mess is active.
      </Alert>
    );
  }
  return <>{children(messId, can(role, PERMISSIONS.MEALS_VOID))}</>;
}

function Failed({ error, retry, title }: { error: unknown; retry: () => void; title: string }) {
  const failure = describeCollectionError(error);
  return (
    <div className="space-y-3">
      <Alert tone="error" title={title}>
        {failure.message}
        {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
      </Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

const collectionBadges = (c: Pick<MealCollectionView, "attempt" | "void">) => (
  <>
    {c.void ? <Badge tone="danger">Voided</Badge> : <Badge tone="success">Counts</Badge>}
    {c.attempt > 1 ? <Badge tone="brand">Collected again (#{c.attempt})</Badge> : null}
  </>
);

// ── History ─────────────────────────────────────────────────────────────────────────────────────────────

/** Which collections the list shows, besides the meal picked on the cards (`show` in the address). */
type Show = "all" | "counts" | "voided" | "again";

const SHOW_OPTIONS: { value: Show; label: string }[] = [
  { value: "all", label: "All" },
  { value: "counts", label: "Counts" },
  { value: "voided", label: "Voided" },
  { value: "again", label: "Collected again" },
];

const isShow = (value: string | null): value is Show => SHOW_OPTIONS.some((o) => o.value === value);

const matchesShow = (c: MealCollectionView, show: Show) =>
  show === "all" ? true : show === "counts" ? !c.void : show === "voided" ? c.void !== null : c.attempt > 1;

/** Same pill shape as the student list's status pills. */
const PILL = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold";

export function MealCollectionsPage() {
  return <CollectionsGate>{(messId) => <Collections messId={messId} />}</CollectionsGate>;
}

function Collections({ messId }: { messId: string }) {
  const { membership } = useMess();
  const clock = useAllMealTypes(messId);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const asked = params.get("date");
  const date = asked && isMenuDate(asked) ? asked : (clock.data?.businessDate ?? "");
  const meal = params.get("meal");
  const mealTypeId = meal && clock.data?.items.some((t) => t.id === meal) ? meal : undefined;
  const asShow = params.get("show");
  const show: Show = isShow(asShow) ? asShow : "all";
  // The whole day in one read: the meal cards count every meal, and the list is filtered here.
  const list = useMealCollections(messId, date, undefined, clock.isSuccess);
  const isToday = clock.isSuccess && date === clock.data.businessDate;
  const today = useMessToday(messId, isToday);
  const live = isToday && today.data?.date === date ? today.data : undefined;

  const setFilter = (next: { date?: string; mealTypeId?: string | undefined; show?: Show }) => {
    const p = new URLSearchParams(params);
    if (next.date !== undefined) {
      if (next.date === clock.data?.businessDate) p.delete("date");
      else p.set("date", next.date);
    }
    if ("mealTypeId" in next) {
      if (next.mealTypeId) p.set("meal", next.mealTypeId);
      else p.delete("meal");
    }
    if (next.show !== undefined) {
      if (next.show === "all") p.delete("show");
      else p.set("show", next.show);
    }
    setParams(p);
  };

  return (
    <div className="space-y-[1.375rem]">
      <div className="flex flex-wrap items-end gap-3.5">
        <div className="mr-auto min-w-0">
          <p className="truncate text-[0.8125rem] font-semibold text-brand-700">{membership.messName}</p>
          <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">Meal collections</h1>
        </div>
        {clock.isSuccess ? <DayPicker date={date} businessDate={clock.data.businessDate} onChange={(d) => setFilter({ date: d })} /> : null}
      </div>

      {clock.isPending ? (
        <ListSkeleton label="Loading meal collections…" rows={4} />
      ) : clock.isError ? (
        <Failed title="Could not load meal collections" error={clock.error} retry={() => void clock.refetch()} />
      ) : (
        <>
          {live ? <ServingNow data={live} /> : null}
          <MealCards
            clock={clock.data}
            items={list.data?.items}
            timeZone={list.data?.timeZone ?? clock.data.timeZone}
            live={live}
            mealTypeId={mealTypeId}
            onPick={(id) => setFilter({ mealTypeId: id })}
          />
          {list.isPending ? (
            <ListSkeleton label="Loading meal collections…" rows={4} />
          ) : list.isError ? (
            <Failed title="Could not load meal collections" error={list.error} retry={() => void list.refetch()} />
          ) : list.data.items.length === 0 ? (
            <EmptyState title={`No meal collections on ${formatMenuDate(date, "short")}`} icon={<ClipboardCheckIcon className="size-6" />} />
          ) : (
            <CollectionList
              messId={messId}
              clock={clock.data}
              items={list.data.items}
              timeZone={list.data.timeZone}
              mealTypeId={mealTypeId}
              show={show}
              query={query}
              onQuery={setQuery}
              onShow={(s) => setFilter({ show: s })}
              onClear={() => {
                setQuery("");
                setFilter({ show: "all" });
              }}
              dimmed={list.isPlaceholderData}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Previous day, the date itself (typed or picked), next day; and a way back to today. */
function DayPicker({ date, businessDate, onChange }: { date: string; businessDate: string; onChange: (date: string) => void }) {
  const dateId = useId();
  const step = "grid size-9.5 shrink-0 place-items-center rounded-full text-lg transition-colors hover:bg-[#f3ece2]";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {date !== businessDate ? (
        <Button size="sm" variant="ghost" onClick={() => onChange(businessDate)}>
          Today
        </Button>
      ) : null}
      <div className="flex items-center gap-1 rounded-full border border-[#e7ddd0] bg-white p-1">
        <button type="button" aria-label="Previous day" className={step} onClick={() => onChange(shiftDate(date, -1))}>
          ‹
        </button>
        <label htmlFor={dateId} className="sr-only">
          Date
        </label>
        <DateInput
          id={dateId}
          type="date"
          value={date}
          onChange={(e) => {
            if (isMenuDate(e.target.value)) onChange(e.target.value);
          }}
          className="min-h-9.5 w-auto rounded-full border-0 bg-transparent pl-2.5 text-sm font-semibold text-charcoal tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200"
        />
        <button type="button" aria-label="Next day" className={step} onClick={() => onChange(shiftDate(date, 1))}>
          ›
        </button>
      </div>
    </div>
  );
}

/** The meal being served now; else the next one today; else the last one (the same choice as Today). */
function featuredMeal(meals: TodayMealView[]): { meal: TodayMealView; label: string } | null {
  const open = meals.filter((m) => !m.closed && m.service);
  const serving = open.find((m) => m.service!.phase === "IN_SERVICE");
  if (serving) return { meal: serving, label: "Serving now" };
  const next = open.filter((m) => m.service!.phase !== "ENDED").sort((a, b) => a.service!.startsAt.localeCompare(b.service!.startsAt))[0];
  if (next) return { meal: next, label: "Up next" };
  const last = open.at(-1);
  return last ? { meal: last, label: "Last meal today" } : null;
}

const ofExpected = (m: TodayMealView) => `${m.counts.collected}${m.counts.expectedTotal > 0 ? ` of ${m.counts.expectedTotal}` : ""}`;

/** One meal of today in a word or two: closed, serving, done, or when it opens. Null when nothing is known. */
function mealState(m: TodayMealView, timeZone: string): string | null {
  if (m.closed) return "Closed";
  if (!m.service) return null;
  if (m.service.phase === "IN_SERVICE") return "Serving now";
  if (m.service.phase === "ENDED") return "Done";
  return `Opens at ${formatTimeIn(m.service.startsAt, timeZone)}`;
}

/** Today only: the meal being served (or next) against what was expected, and a word on the others. */
function ServingNow({ data }: { data: TodayResponse }) {
  const pick = featuredMeal(data.meals);
  if (!pick) return null;
  const { meal, label } = pick;
  const expected = meal.counts.expectedTotal;
  const pct = expected > 0 ? Math.min(100, Math.round((meal.counts.collected / expected) * 100)) : 0;
  const time = meal.service ? `${formatTimeIn(meal.service.startsAt, data.timeZone)}–${formatTimeIn(meal.service.endsAt, data.timeZone)}` : null;
  const others = data.meals.filter((m) => m.mealTypeId !== meal.mealTypeId);
  return (
    <section aria-label={label} className="flex flex-wrap items-center gap-x-7 gap-y-4 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
      <div className="min-w-0 flex-[1_1_17.5rem]">
        <p className="flex items-center gap-2 text-[0.8125rem] font-semibold text-[#e3efe0]">
          <span aria-hidden="true" className={`size-2 rounded-full bg-white ${label === "Serving now" ? "ring-4 ring-white/20" : ""}`} />
          {label} · {meal.name}
          {time ? ` · ${time}` : ""}
        </p>
        <p className="mt-1.5 font-display text-[1.875rem] leading-tight font-semibold">{ofExpected(meal)} collected</p>
        {expected > 0 ? (
          <div aria-hidden="true" className="mt-3.5 h-2 overflow-hidden rounded-full bg-white/20">
            <div className="h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
          </div>
        ) : null}
      </div>
      {others.length > 0 ? (
        <ul aria-label="Other meals today" className="flex flex-wrap gap-2.5 text-[0.8125rem]">
          {others.map((m) => {
            const state = mealState(m, data.timeZone);
            const counts = m.closed || state?.startsWith("Opens") ? null : ofExpected(m);
            return (
              <li key={m.mealTypeId} className="rounded-full bg-white/12 px-3.5 py-2">
                {[m.name, state?.toLowerCase(), counts].filter(Boolean).join(" · ")}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

const timeSpan = (items: MealCollectionView[], timeZone: string): string | null => {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a.collectedAt.localeCompare(b.collectedAt));
  const first = formatTimeIn(sorted[0]!.collectedAt, timeZone);
  const last = formatTimeIn(sorted.at(-1)!.collectedAt, timeZone);
  return first === last ? first : `${first} – ${last}`;
};

/** One card per meal of the day (and one for all of them): counts that also pick the meal the list shows. */
function MealCards({
  clock,
  items,
  timeZone,
  live,
  mealTypeId,
  onPick,
}: {
  clock: MealTypeListResponse;
  items: MealCollectionView[] | undefined;
  timeZone: string;
  live: TodayResponse | undefined;
  mealTypeId: string | undefined;
  onPick: (mealTypeId: string | undefined) => void;
}) {
  const all = items ?? [];
  const voided = all.filter((c) => c.void).length;
  const again = all.filter((c) => c.attempt > 1).length;
  // An archived meal only gets a card when it has collections on this day (or is the one picked).
  const meals = [...clock.items]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .filter((t) => !t.archived || t.id === mealTypeId || all.some((c) => c.mealTypeId === t.id));
  return (
    <div role="group" aria-label="Meals" className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3.5">
      <MealCard
        label="All meals"
        photo={IMAGES.website.loginThali}
        count={items ? all.length - voided : undefined}
        hint={items ? (voided + again > 0 ? `${voided} voided · ${again} collected again` : "Every meal of the day") : "\u00a0"}
        picked={mealTypeId === undefined}
        onPick={() => onPick(undefined)}
      />
      {meals.map((t) => {
        const ofMeal = all.filter((c) => c.mealTypeId === t.id);
        const today = live?.meals.find((m) => m.mealTypeId === t.id);
        const state = today ? mealState(today, live!.timeZone) : null;
        const span = timeSpan(
          ofMeal.filter((c) => !c.void),
          timeZone,
        );
        return (
          <MealCard
            key={t.id}
            label={t.name}
            photo={mealImage(t.defaultKey) ?? mealPhoto(t.name)}
            count={items ? ofMeal.filter((c) => !c.void).length : undefined}
            hint={items ? [state, span].filter(Boolean).join(" · ") || "No collections" : "\u00a0"}
            picked={mealTypeId === t.id}
            onPick={() => onPick(t.id)}
          />
        );
      })}
    </div>
  );
}

/** A meal card. Picked, the meal's photo fills it; otherwise it is white with the photo as a small round thumbnail. */
function MealCard({ label, photo, count, hint, picked, onPick }: { label: string; photo: string | null; count: number | undefined; hint: string; picked: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={`relative isolate flex min-h-38 flex-col gap-2.5 overflow-hidden rounded-3xl px-5 py-[1.125rem] text-left transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_30px_-24px_rgba(37,37,37,0.45)] ${
        picked ? "border-2 border-brand-600 bg-charcoal text-white shadow-[0_18px_30px_-18px_rgba(199,71,50,0.55)]" : "border border-[#efe6da] bg-white text-charcoal"
      }`}
    >
      {picked && photo ? (
        <>
          <img src={photo} alt="" className="absolute inset-0 -z-10 size-full object-cover" />
          <span aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-t from-charcoal/90 via-charcoal/55 to-charcoal/10" />
        </>
      ) : null}
      <span className="flex min-h-11 items-center justify-between gap-2">
        <span className={`text-[0.8125rem] font-semibold ${picked ? "rounded-full bg-charcoal/45 px-2.5 py-1 text-white" : "text-[#5b524a]"}`}>{label}</span>
        {picked ? null : photo ? (
          <img src={photo} alt="" className="size-11 shrink-0 rounded-full object-cover ring-[3px] ring-cream" />
        ) : (
          <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600 ring-[3px] ring-cream">
            <CalendarIcon className="size-5" />
          </span>
        )}
      </span>
      <span className="font-display text-4xl leading-none font-semibold tabular-nums">{count ?? <span className={picked ? "text-white/50" : "text-stone-300"}>–</span>}</span>
      <span className={`text-xs ${picked ? "text-white/90" : "text-[#6b6158]"}`}>{hint}</span>
    </button>
  );
}

function CollectionList({
  messId,
  clock,
  items,
  timeZone,
  mealTypeId,
  show,
  query,
  onQuery,
  onShow,
  onClear,
  dimmed,
}: {
  messId: string;
  clock: MealTypeListResponse;
  items: MealCollectionView[];
  timeZone: string;
  mealTypeId: string | undefined;
  show: Show;
  query: string;
  onQuery: (query: string) => void;
  onShow: (show: Show) => void;
  onClear: () => void;
  dimmed: boolean;
}) {
  const searchId = useId();
  const ofMeal = items.filter((c) => mealTypeId === undefined || c.mealTypeId === mealTypeId);
  const q = query.trim().toLowerCase();
  const shown = ofMeal
    .filter((c) => matchesShow(c, show) && (!q || c.studentName.toLowerCase().includes(q) || c.collectedByName.toLowerCase().includes(q)))
    .sort((a, b) => a.collectedAt.localeCompare(b.collectedAt));
  const counted = ofMeal.filter((c) => !c.void).length;
  const voided = ofMeal.length - counted;

  // Grouped by meal, in the mess's meal order; a meal type the clock does not know goes last.
  const order = new Map(clock.items.map((t) => [t.id, t.sortOrder]));
  const groups = [...new Set(shown.map((c) => c.mealTypeId))]
    .sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
    .map((id) => {
      const rows = shown.filter((c) => c.mealTypeId === id);
      const n = rows.filter((c) => !c.void).length;
      return { id, name: rows[0]!.mealName, rows, note: `${n} counted${rows.length > n ? ` · ${rows.length - n} voided` : ""}` };
    });

  return (
    <div className="space-y-[1.375rem]">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-[1_1_20rem]">
          <label htmlFor={searchId} className="sr-only">
            Search collections
          </label>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-slate-400">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Search by student or staff"
            className="block min-h-12 w-full rounded-full border border-[#e7ddd0] bg-white pr-4 pl-11 text-[0.9375rem] text-charcoal transition-[border-color,box-shadow] duration-150 placeholder:text-stone-400 hover:border-[#d6c8b5] focus:border-brand-600 focus:ring-4 focus:ring-brand-100 focus:outline-none"
          />
        </div>
        <div role="group" aria-label="Show collections" className="flex flex-wrap gap-0.5 rounded-full bg-[#f3ece2] p-1">
          {SHOW_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={show === option.value}
              onClick={() => onShow(option.value)}
              className={`min-h-10 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors duration-150 ${
                show === option.value ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "text-[#6b6158] hover:text-charcoal"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <p className="-mt-2 text-sm text-[#5b524a]">
        <span className="font-semibold text-charcoal">{counted}</span> counted · <span className="font-semibold text-charcoal">{voided}</span> voided
        {shown.length !== ofMeal.length ? ` · ${shown.length} shown` : ""}
      </p>

      {shown.length === 0 ? (
        <EmptyState title="No collections match these filters" action={<Button onClick={onClear}>Clear filters</Button>} />
      ) : (
        <section aria-label="Collections" className={`overflow-hidden rounded-3xl border border-[#efe6da] bg-white transition-opacity ${dimmed ? "opacity-60" : ""}`}>
          {groups.map((g, index) => (
            <div key={g.id}>
              <h2 className={`flex items-baseline justify-between gap-3 bg-cream px-[1.375rem] py-2 font-display text-[0.9375rem] font-semibold text-brand-700 ${index > 0 ? "border-t border-[#f3ece2]" : ""}`}>
                {g.name}
                <span className="font-sans text-[0.8125rem] font-medium text-[#6b6158]">{g.note}</span>
              </h2>
              <ul aria-label={g.name}>
                {g.rows.map((c) => (
                  <CollectionRow key={c.id} messId={messId} c={c} timeZone={timeZone} />
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function CollectionRow({ messId, c, timeZone }: { messId: string; c: MealCollectionView; timeZone: string }) {
  const href = collectionPath(messId, c.id);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-[#f3ece2] px-[1.375rem] py-3.5 transition-colors hover:bg-cream/60">
      <span className="w-12 text-sm font-semibold text-[#5b524a] tabular-nums">{formatTimeIn(c.collectedAt, timeZone)}</span>
      <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-full text-sm font-bold ${avatarTone(c.memberId)} ${c.void ? "opacity-50" : ""}`}>
        {initials(c.studentName)}
      </span>
      <span className="min-w-0 flex-[1_1_12.5rem]">
        <Link
          to={href}
          className={`block truncate text-[0.9375rem] font-semibold underline-offset-4 hover:text-brand-700 hover:underline ${c.void ? "text-[#6b6158] line-through" : "text-charcoal"}`}
        >
          {c.studentName}
        </Link>
        <span className={`block truncate text-[0.8125rem] ${c.void ? "text-red-800" : "text-[#5b524a]"}`}>{c.void ? `Voided: ${c.void.reason}` : `Recorded by ${c.collectedByName}`}</span>
      </span>
      <span className="flex flex-wrap gap-1.5">
        {c.void ? (
          <span className={`${PILL} bg-red-50 text-red-800`}>
            <CloseIcon className="size-3.5" strokeWidth="2.2" />
            Voided
          </span>
        ) : (
          <span className={`${PILL} bg-[#ebf6f0] text-[#1f6a49]`}>
            <CheckIcon className="size-3.5" strokeWidth="2.2" />
            Counts
          </span>
        )}
        {c.attempt > 1 ? (
          <span className={`${PILL} bg-[#fdf6e9] text-[#845a15]`}>
            <RefreshIcon className="size-3.5" strokeWidth="2.2" />
            Collected again (#{c.attempt})
          </span>
        ) : null}
      </span>
      <Link to={href} aria-label={`Open ${c.studentName}'s collection`} className="grid size-9 place-items-center rounded-full text-stone-400 transition-colors hover:bg-[#f3ece2] hover:text-brand-700">
        <ChevronRightIcon className="size-[1.125rem]" strokeWidth="2" />
      </Link>
    </li>
  );
}

// ── Detail and void ─────────────────────────────────────────────────────────────────────────────────────

export function MealCollectionDetailPage() {
  const { collectionId = "" } = useParams();
  return <CollectionsGate>{(messId, mayVoid) => <CollectionDetail key={collectionId} messId={messId} id={collectionId} mayVoid={mayVoid} />}</CollectionsGate>;
}

function CollectionDetail({ messId, id, mayVoid }: { messId: string; id: string; mayVoid: boolean }) {
  const detail = useMealCollection(messId, id);
  const clock = useAllMealTypes(messId);
  const toast = useToast();
  const [voiding, setVoiding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const back = (
    <nav aria-label="Meal collections" className="text-sm">
      <Link to={collectionsPath(messId, detail.data ? { date: detail.data.date } : {})} className={backLinkClass} aria-label="Back to Meal collections" title="Back to Meal collections">
        <ArrowLeftIcon className="size-4" />
      </Link>
    </nav>
  );

  if (detail.isPending || clock.isPending) {
    return (
      <div className="space-y-5">
        {back}
        <ListSkeleton label="Loading the collection…" rows={3} />
      </div>
    );
  }
  if (detail.isError || clock.isError) {
    return (
      <div className="space-y-5">
        {back}
        <Failed
          title="Could not load this collection"
          error={detail.error ?? clock.error}
          retry={() => {
            if (detail.isError) void detail.refetch();
            if (clock.isError) void clock.refetch();
          }}
        />
      </div>
    );
  }

  const c = detail.data;
  const tz = clock.data.timeZone;
  return (
    <div className="space-y-5">
      {back}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold sm:text-2xl">{c.studentName}</h1>
          {collectionBadges(c)}
        </div>
        <p className="text-sm text-slate-600">
          {c.mealName} · {formatMenuDate(c.date)}
        </p>
      </div>

      {notice ? <Alert tone="info">{notice}</Alert> : null}

      <section aria-labelledby="record-heading" className={`${cardClass} p-5`}>
        <h2 id="record-heading" className="mb-3 text-base font-semibold">
          Collection record
        </h2>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Field label="Collected at">{formatInstant(c.collectedAt, tz)}</Field>
          <Field label="Recorded by">{c.collectedByName}</Field>
          <Field label="Meal">{c.mealName}</Field>
          <Field label="Menu served">
            <Link to={mealHistoryPath(messId, c.date, c.mealTypeId, c.publishedVersion)} className={linkClass}>
              Version {c.publishedVersion}
            </Link>
          </Field>
          <Field label="Collection">{c.attempt === 1 ? "First collection of this meal" : `Collected again after a void (#${c.attempt})`}</Field>
        </dl>
      </section>

      {c.void ? (
        <section aria-labelledby="void-heading" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-900">
          <h2 id="void-heading" className="mb-3 text-base font-semibold">
            Voided
          </h2>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Field label="Reason" wide>
              {c.void.reason}
            </Field>
            <Field label="Voided by">{c.void.voidedByName}</Field>
            <Field label="Voided at">{formatInstant(c.void.voidedAt, tz)}</Field>
          </dl>
          <p className="mt-4 text-xs opacity-85">This collection no longer counts as served. The record above is kept unchanged.</p>
        </section>
      ) : mayVoid ? (
        <section aria-labelledby="void-action-heading" className={`${cardClass} flex flex-wrap items-center gap-4 p-5`}>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="void-action-heading" className="text-base font-semibold">
              Recorded by mistake?
            </h2>
            <p className="text-sm text-slate-600">Voiding needs a reason. The student can then collect this meal again.</p>
          </div>
          <Button variant="danger" onClick={() => setVoiding(true)}>
            Void collection…
          </Button>
        </section>
      ) : null}

      {voiding ? (
        <VoidCollectionDialog
          messId={messId}
          collection={c}
          onClose={() => setVoiding(false)}
          onDone={(outcome) => {
            setVoiding(false);
            if (outcome === "voided") {
              toast.show("success", "Collection voided.");
            } else {
              setNotice("This collection had already been voided, so nothing was changed. The void that was recorded is shown below.");
              void detail.refetch();
            }
          }}
        />
      ) : null}
    </div>
  );
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-medium uppercase tracking-wide opacity-70">{label}</dt>
      <dd className="mt-0.5 break-words font-medium">{children}</dd>
    </div>
  );
}
