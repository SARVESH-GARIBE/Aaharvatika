import { IMAGES } from "../../lib/images";
import {
  MAHARASHTRA_CITIES,
  MAX_IMPORT_ROWS,
  PERMISSIONS,
  serviceWindowRequestSchema,
  type ImportRowResult,
  type ImportStudentsResponse,
  type MealTypeResponse,
  type MemberResponse,
  type StaffRole,
  type AttendanceStatus,
} from "@aaharvatika/shared";
import { useId, useState, type ChangeEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { SearchableSelect } from "../../components/ui/SearchableSelect";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { backLinkClass, cardClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { FormDialog, Select, TextInput } from "../../features/billing/ui";
import { parseStudentCsv, STUDENT_CSV_TEMPLATE } from "../../features/mess/csv";
import { InviteKitchenStaffDialog, PendingStaffInvitations } from "../../features/staff-invitations/StaffInvitations";
import { useMembers, useMenuSettings, useMessProfile, useSetupActions, useStaffActions, useStudentSetupActions } from "../../features/mess/mess.queries";
import { useAllMealTypes } from "../../features/publishing/publishing.queries";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, BookIcon, ClipboardCheckIcon, PlusIcon, ShieldIcon, UserOffIcon, UsersIcon } from "../../components/ui/icons";
import { useAttendanceDay } from "../../features/attendance/attendance.queries";
import { Avatar, BillingHeader, FilterTile, Panel, Pill, TileRow } from "../../features/billing/look";
import { useTemplates } from "../../features/templates/templates.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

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

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// ── Mess setup ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Everything a new mess configures before it runs: time zone, meal types and their service
 * times, and the default menu template. Also works while a legacy mess is still PENDING (the server allows setup then).
 */
export function MessSetupPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) {
    return (
      <Alert tone="info" title="Mess setup">
        Your role cannot change the mess setup.
      </Alert>
    );
  }
  if (membership.messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Its setup cannot be changed while it is suspended.
      </Alert>
    );
  }
  return <Setup messId={membership.messId} status={membership.messStatus} />;
}

/** The mess's Maharashtra city: chosen from the fixed list, saved on its own. */
export function CityPicker({ messId }: { messId: string }) {
  const profile = useMessProfile(messId);
  const actions = useSetupActions(messId);
  const toast = useToast();
  const [city, setCity] = useState<string | null>(null);
  const cityId = useId();
  if (profile.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (profile.isError) return <ErrorNote error={profile.error} />;
  const saved = profile.data.city;
  const value = city ?? saved ?? "";
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56">
          <label htmlFor={cityId} className={labelClass}>
            City
          </label>
          <SearchableSelect id={cityId} value={value} onChange={setCity} options={MAHARASHTRA_CITIES} placeholder="Choose a city" />
        </div>
        <Button
          loading={actions.setCity.isPending}
          disabled={value === "" || value === saved}
          onClick={() => actions.setCity.mutate(value, { onSuccess: () => (setCity(null), toast.show("success", `City set to ${value}.`)) })}
        >
          Save city
        </Button>
      </div>
      <ErrorNote error={actions.setCity.error} />
    </>
  );
}

const MEAL_LOOKS = [
  { tile: "bg-[#fdf6e9] text-[#845a15]", block: "bg-[#fdf6e9] text-[#845a15]" },
  { tile: "bg-brand-50 text-brand-700", block: "bg-brand-50 text-brand-700" },
  { tile: "bg-[#e3efe0] text-[#3f6b3a]", block: "bg-[#e3efe0] text-[#3f6b3a]" },
  { tile: "bg-[#eef0f7] text-[#3b4a7a]", block: "bg-[#eef0f7] text-[#3b4a7a]" },
  { tile: "bg-[#f3ece2] text-[#5b4636]", block: "bg-[#f3ece2] text-[#5b4636]" },
] as const;
const hours = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h + m / 60;
};
const clockText = (h: number) => (h === 0 || h === 24 ? "12 am" : h === 12 ? "12 pm" : h < 12 ? `${h} am` : `${h - 12} pm`);
const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const REACH = { backgroundImage: "repeating-linear-gradient(45deg, #dcead7 0 3px, #ffffff 3px 6px)" };

function Setup({ messId, status }: { messId: string; status: "PENDING" | "ACTIVE" | "SUSPENDED" }) {
  const types = useAllMealTypes(messId);
  const profile = useMessProfile(messId);
  const settings = useMenuSettings(messId);
  const actions = useSetupActions(messId);
  const toast = useToast();
  const [newType, setNewType] = useState("");
  const [timing, setTiming] = useState<MealTypeResponse | null>(null);
  const [renaming, setRenaming] = useState<MealTypeResponse | null>(null);

  if (types.isPending) return <ListSkeleton label="Loading the mess setup…" rows={3} />;
  if (types.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load the mess setup">
          {describeError(types.error).message}
        </Alert>
        <Button onClick={() => void types.refetch()}>Try again</Button>
      </div>
    );
  }
  const t = types.data;
  // The order meals are shown in everywhere (menus, kitchen, Today). Only active types are ordered.
  const active = t.items.filter((i) => !i.archived);
  const archived = t.items.filter((i) => i.archived);
  const move = (id: string, by: -1 | 1) => {
    const ids = active.map((i) => i.id);
    const at = ids.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to] as string, ids[at] as string];
    actions.reorderMealTypes.mutate(ids);
  };
  const missingTimes = active.filter((i) => !i.currentWindow && i.upcomingWindows.length === 0);
  const city = profile.data?.city ?? null;
  const hasDefault = Boolean(settings.data?.defaultTemplateId);
  const checks: Array<{ label: string; hint: string; done: boolean }> = [
    { label: "City chosen", hint: city ?? "Not chosen yet", done: Boolean(city) },
    { label: "Meals added", hint: active.length ? `${active.length} ${active.length === 1 ? "meal" : "meals"}` : "None yet", done: active.length > 0 },
    { label: "Service times set", hint: active.length === 0 ? "Add a meal first" : missingTimes.length ? `Missing for ${missingTimes.map((m) => m.name).join(", ")}` : `All ${active.length} ${active.length === 1 ? "meal" : "meals"}`, done: active.length > 0 && missingTimes.length === 0 },
    { label: "Default menu", hint: hasDefault ? "Chosen" : "Not chosen yet", done: hasDefault },
  ];
  const done = checks.filter((c) => c.done).length;

  return (
    <div className="space-y-5">
      <BillingHeader
        title="Mess setup"
        description="Your meals, when they're served, and the menu you start from. Every other page follows this."
        actions={
          <span className={`inline-flex min-h-10 items-center gap-2 rounded-full border border-[#efe6da] bg-white px-3.5 text-[0.8125rem] font-semibold ${status === "ACTIVE" ? "text-[#3f6b3a]" : "text-[#845a15]"}`}>
            <span aria-hidden="true" className={`size-2 rounded-full ${status === "ACTIVE" ? "bg-[#3f6b3a]" : "bg-[#c08a2e]"}`} />
            Mess {status.toLowerCase()}
          </span>
        }
      />

      {status === "ACTIVE" ? null : (
        <Alert tone="warning" title={status === "SUSPENDED" ? "This mess is suspended" : "This mess is not active"}>
          Setup is available, but students and meal operations open once the mess is active.
        </Alert>
      )}

      <section aria-label="Setup checklist" className="flex flex-wrap items-center gap-[1.125rem] rounded-[1.75rem] border border-[#f3ece2] bg-cream px-[1.375rem] py-[1.125rem]">
        <div className="min-w-0 flex-[1_1_13rem]">
          <p className="font-display text-[1.375rem] font-semibold text-charcoal">{done === checks.length ? "Your mess is fully set up" : `${done} of ${checks.length} done`}</p>
          <div role="img" aria-label={`${done} of ${checks.length} setup steps done`} className="mt-2.5 h-2 overflow-hidden rounded-full bg-[#efe6da]">
            <div className="h-full rounded-full bg-[#3f6b3a]" style={{ width: `${(done / checks.length) * 100}%` }} />
          </div>
        </div>
        <ol className="grid flex-[3_1_32rem] grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-2.5">
          {checks.map((c) => (
            <li key={c.label} className={`flex items-center gap-2.5 rounded-2xl border bg-white px-3 py-2.5 ${c.done ? "border-[#efe6da]" : "border-[#f0d9a8]"}`}>
              <span aria-hidden="true" className={`grid size-[1.625rem] shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold ${c.done ? "bg-[#e3efe0] text-[#3f6b3a]" : "bg-[#fdf6e9] text-[#845a15]"}`}>
                {c.done ? "✓" : "!"}
              </span>
              <span className="min-w-0">
                <strong className="block text-sm font-semibold">
                  {c.label}
                  <span className="sr-only">{c.done ? ": done" : ": to do"}</span>
                </strong>
                <span className="block truncate text-xs text-[#6b6158]">{c.hint}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Meals and service times" actions={<span className="text-[0.8125rem] text-[#6b6158]">The order here is the order everywhere: menus, kitchen and Today.</span>}>
          <div className="space-y-4">
            {missingTimes.length > 0 ? (
              <Alert tone="info">Set the service times of {missingTimes.map((m) => m.name).join(", ")}: menus can be published, and students can collect, only for meals with times.</Alert>
            ) : null}
            <DayAtAGlance meals={active} />
            <ul aria-label="Meal types" className="space-y-2.5">
              {active.map((m, i) => {
                const look = MEAL_LOOKS[i % MEAL_LOOKS.length]!;
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-3.5 rounded-[1.25rem] border border-[#efe6da] px-4 py-3.5">
                    {active.length > 1 ? (
                      <span className="flex flex-col">
                        <button type="button" aria-label={`Move ${m.name} up`} disabled={i === 0 || actions.reorderMealTypes.isPending} onClick={() => move(m.id, -1)} className="grid h-6 w-8 place-items-center rounded-lg text-[#5b524a] hover:bg-[#f3ece2] disabled:text-[#d6cbbd] disabled:hover:bg-transparent">
                          <ArrowUpIcon className="size-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={`Move ${m.name} down`} disabled={i === active.length - 1 || actions.reorderMealTypes.isPending} onClick={() => move(m.id, 1)} className="grid h-6 w-8 place-items-center rounded-lg text-[#5b524a] hover:bg-[#f3ece2] disabled:text-[#d6cbbd] disabled:hover:bg-transparent">
                          <ArrowDownIcon className="size-3.5" aria-hidden="true" />
                        </button>
                      </span>
                    ) : null}
                    <span aria-hidden="true" className={`grid size-11 shrink-0 place-items-center rounded-[0.875rem] font-display text-xl font-semibold ${look.tile}`}>
                      {m.name.charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-[1_1_12rem]">
                      <p className="text-base font-semibold">{m.name}</p>
                      <p className={`mt-0.5 text-sm tabular-nums ${m.currentWindow ? "text-[#5b524a]" : "font-semibold text-[#845a15]"}`}>{m.currentWindow ? `${m.currentWindow.startsAt}–${m.currentWindow.endsAt}` : "No service time"}</p>
                      {m.upcomingWindows.length ? (
                        <p className="mt-1.5 flex flex-wrap gap-1.5">
                          {m.upcomingWindows.map((w) => (
                            <span key={w.effectiveFrom} className="rounded-full bg-[#fdf6e9] px-2.5 py-0.5 text-xs font-semibold text-[#845a15]">
                              From {shortDate(w.effectiveFrom)}: {w.startsAt}–{w.endsAt}
                            </span>
                          ))}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => (actions.setServiceWindow.reset(), setTiming(m))}>
                        Set times…
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => (actions.renameMealType.reset(), setRenaming(m))}>
                        Rename…
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={actions.archiveMealType.isPending && actions.archiveMealType.variables?.id === m.id}
                        onClick={() => actions.archiveMealType.mutate({ id: m.id, archived: true }, { onSuccess: () => toast.show("success", `${m.name} archived.`) })}
                      >
                        Archive
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {active.length === 0 ? <p className="text-sm text-[#6b6158]">No meals yet. Add your first one below.</p> : null}
            <ErrorNote error={actions.archiveMealType.error} />
            <ErrorNote error={actions.reorderMealTypes.error} />
            <form
              className="flex flex-wrap items-center gap-2.5 rounded-[1.25rem] border border-dashed border-[#e6dccd] py-2.5 pr-2.5 pl-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newType.trim()) return;
                actions.createMealType.mutate(newType.trim(), { onSuccess: () => (setNewType(""), toast.show("success", "Meal type added. Set its service times next.")) });
              }}
            >
              <PlusIcon className="size-[1.125rem] shrink-0 text-brand-700" aria-hidden="true" />
              <label htmlFor="new-meal-type" className="sr-only">
                Add a meal type
              </label>
              <input id="new-meal-type" value={newType} onChange={(e) => setNewType(e.target.value)} placeholder="Add a meal type, e.g. Evening snacks" className="min-h-10 min-w-0 flex-1 bg-transparent text-sm text-charcoal outline-none placeholder:text-[#9a8f84]" />
              <Button type="submit" variant="primary" loading={actions.createMealType.isPending}>
                Add
              </Button>
            </form>
            <ErrorNote error={actions.createMealType.error} />
            {archived.length ? (
              <details className="border-t border-[#f3ece2] pt-3">
                <summary className="cursor-pointer text-[0.8125rem] font-semibold text-[#5b524a]">Archived meals ({archived.length})</summary>
                <ul aria-label="Archived meals" className="mt-2.5 space-y-2">
                  {archived.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-cream px-3.5 py-2.5 text-sm">
                      <span className="mr-auto">
                        <strong>{m.name}</strong> <Badge tone="neutral">Archived</Badge>
                        {m.currentWindow ? <span className="text-[#6b6158]"> · was {m.currentWindow.startsAt}–{m.currentWindow.endsAt}</span> : null}
                      </span>
                      <Button
                        size="sm"
                        loading={actions.archiveMealType.isPending && actions.archiveMealType.variables?.id === m.id}
                        onClick={() => actions.archiveMealType.mutate({ id: m.id, archived: false }, { onSuccess: () => toast.show("success", `${m.name} restored.`) })}
                      >
                        Restore
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        </Panel>

        <aside className="space-y-5">
          <Panel title={<SideTitle icon={<PinIcon />} tone="bg-[#f3ece2] text-[#5b4636]" title="Location" />}>
            <div className="space-y-3">
              <CityPicker messId={messId} />
              {profile.data ? (
                <dl className="text-sm">
                  <div className="flex justify-between border-t border-[#f3ece2] py-2">
                    <dt className="text-[#5b524a]">Time zone</dt>
                    <dd className="font-semibold">{profile.data.timeZone}</dd>
                  </div>
                </dl>
              ) : null}
              <p className="text-xs text-[#6b6158]">The time zone decides when your day starts and ends.</p>
            </div>
          </Panel>
          <DefaultTemplate messId={messId} />
          <Panel tone="cream" title="Also set up">
            <ul className="text-sm">
              {[
                ["closures", "Closures and weekly offs"],
                ["billing/plans", "Billing plans and policy"],
                ["students/import", "Import students"],
              ].map(([path, label]) => (
                <li key={path} className="border-b border-[#efe6da] last:border-b-0">
                  <Link to={`/m/${encodeURIComponent(messId)}/${path}`} className="flex justify-between py-2.5 font-semibold text-charcoal hover:text-brand-700">
                    {label}
                    <span aria-hidden="true" className="text-brand-700">
                      →
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </div>

      {timing ? (
        <ServiceWindowDialog
          meal={timing}
          businessDate={t.businessDate}
          pending={actions.setServiceWindow.isPending}
          error={actions.setServiceWindow.error}
          onClose={() => setTiming(null)}
          onSave={(body) => actions.setServiceWindow.mutate({ id: timing.id, body }, { onSuccess: () => (setTiming(null), toast.show("success", `${timing.name} times saved.`)) })}
        />
      ) : null}
      {renaming ? <RenameMealTypeDialog meal={renaming} pending={actions.renameMealType.isPending} error={actions.renameMealType.error} onClose={() => setRenaming(null)} onSave={(name) => actions.renameMealType.mutate({ id: renaming.id, name }, { onSuccess: () => (setRenaming(null), toast.show("success", "Meal type renamed.")) })} /> : null}
    </div>
  );
}

function SideTitle({ icon, tone, title }: { icon: ReactNode; tone: string; title: string }) {
  return (
    <span className="flex items-center gap-3">
      <span aria-hidden="true" className={`grid size-[2.375rem] place-items-center rounded-[0.8rem] ${tone}`}>
        {icon}
      </span>
      {title}
    </span>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-[1.125rem]">
      <path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z" />
      <circle cx="12" cy="9" r="2.5" />
    </svg>
  );
}

/** The day as a strip: each meal's service time, with the 30 minutes either side when students can collect. */
function DayAtAGlance({ meals }: { meals: MealTypeResponse[] }) {
  const timed = meals.map((m, i) => ({ m, i })).filter((x) => x.m.currentWindow);
  if (timed.length === 0) return null;
  const starts = timed.map((x) => hours(x.m.currentWindow!.startsAt));
  const ends = timed.map((x) => hours(x.m.currentWindow!.endsAt));
  const from = Math.max(0, Math.min(6, Math.floor(Math.min(...starts) - 1)));
  const to = Math.min(24, Math.max(23, Math.ceil(Math.max(...ends) + 1)));
  const span = to - from;
  const pct = (h: number) => `${((Math.min(to, Math.max(from, h)) - from) / span) * 100}%`;
  const ticks: number[] = [];
  for (let h = from; h < to; h += 3) ticks.push(h);
  ticks.push(to);
  return (
    <div role="img" aria-label={`The day at a glance: ${timed.map((x) => `${x.m.name} ${x.m.currentWindow!.startsAt} to ${x.m.currentWindow!.endsAt}`).join(", ")}`} className="rounded-[1.25rem] bg-cream px-4 pt-3.5 pb-2.5">
      <div className="relative h-[2.875rem] rounded-xl border border-[#f3ece2] bg-white">
        {timed.map(({ m, i }) => {
          const s = hours(m.currentWindow!.startsAt);
          const e = hours(m.currentWindow!.endsAt);
          const look = MEAL_LOOKS[i % MEAL_LOOKS.length]!;
          return (
            <span key={m.id}>
              <span className="absolute inset-y-1.5 rounded-[0.55rem]" style={{ ...REACH, left: pct(s - 0.5), width: `calc(${pct(e + 0.5)} - ${pct(s - 0.5)})` }} />
              <span title={`${m.name} ${m.currentWindow!.startsAt}–${m.currentWindow!.endsAt}`} className={`absolute inset-y-1.5 flex items-center justify-center overflow-hidden rounded-[0.55rem] text-xs font-semibold whitespace-nowrap ${look.block}`} style={{ left: pct(s), width: `calc(${pct(e)} - ${pct(s)})` }}>
                <span className="sm:hidden">{m.name.slice(0, 1)}</span>
                <span className="hidden sm:inline">{m.name}</span>
              </span>
            </span>
          );
        })}
      </div>
      <div aria-hidden="true" className="mt-1.5 flex justify-between text-[0.6875rem] text-[#6b6158]">
        {ticks.map((h) => (
          <span key={h}>{clockText(h)}</span>
        ))}
      </div>
      <p className="mt-1.5 flex items-center gap-2 text-xs text-[#6b6158]">
        <span aria-hidden="true" className="h-2 w-[1.125rem] rounded" style={REACH} />
        Students can collect 30 minutes before and after each meal.
      </p>
    </div>
  );
}

function ServiceWindowDialog({ meal, businessDate, pending, error, onClose, onSave }: {
  meal: MealTypeResponse;
  businessDate: string;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSave: (body: { startsAt: string; endsAt: string; effectiveFrom: string }) => void;
}) {
  const [startsAt, setStartsAt] = useState(meal.currentWindow?.startsAt ?? "");
  const [endsAt, setEndsAt] = useState(meal.currentWindow?.endsAt ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(nextDay(businessDate));
  const [fieldError, setFieldError] = useState<string | null>(null);
  return (
    <FormDialog
      title={`Service times — ${meal.name}`}
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel="Save times"
      onSubmit={() => {
        const r = serviceWindowRequestSchema.safeParse({ startsAt, endsAt, effectiveFrom });
        if (!r.success) return setFieldError(r.error.issues[0]?.message ?? "Check the times");
        setFieldError(null);
        onSave(r.data);
      }}
    >
      <p>The local time in the mess&apos;s zone when the meal is served. Students can collect from 30 minutes before the start to 30 minutes after the end.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput label="Starts at" placeholder="12:00" value={startsAt} onChange={setStartsAt} hint="24-hour, HH:MM" />
        <TextInput label="Ends at" placeholder="14:30" value={endsAt} onChange={setEndsAt} />
      </div>
      <TextInput label="From" type="date" value={effectiveFrom} onChange={setEffectiveFrom} hint="Started days and locked meals keep their times." error={fieldError} />
    </FormDialog>
  );
}

function RenameMealTypeDialog({ meal, pending, error, onClose, onSave }: { meal: MealTypeResponse; pending: boolean; error: unknown; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(meal.name);
  return (
    <FormDialog title={`Rename ${meal.name}`} onClose={onClose} pending={pending} error={error} submitLabel="Rename" onSubmit={() => name.trim() && onSave(name.trim())}>
      <TextInput label="Name" value={name} onChange={setName}  />
    </FormDialog>
  );
}

function DefaultTemplate({ messId }: { messId: string }) {
  const settings = useMenuSettings(messId);
  const templates = useTemplates(messId, false);
  const actions = useSetupActions(messId);
  const toast = useToast();
  const [choice, setChoice] = useState<string | null>(null);
  const title = <SideTitle icon={<BookIcon className="size-[1.125rem]" />} tone="bg-[#fdf6e9] text-[#845a15]" title="Default menu" />;
  if (settings.isPending || templates.isPending) return <ListSkeleton label="Loading menu settings…" rows={1} />;
  if (settings.isError || templates.isError) return <ErrorNote error={settings.error ?? templates.error} />;
  const current = settings.data.defaultTemplateId ?? "";
  const value = choice ?? current;
  const options = [...templates.data.items.map((x) => ({ id: x.id, name: x.name, hint: x.description ?? `${x.mealCount} ${x.mealCount === 1 ? "meal" : "meals"} planned in the week` })), { id: "", name: "No default", hint: "Choose a template each time" }];
  return (
    <Panel title={title}>
      <div className="space-y-2.5">
        <p className="text-[0.8125rem] text-[#6b6158]">Suggested each time you publish a day's menu.</p>
        {templates.data.items.length === 0 ? (
          <p className="text-sm text-[#5b524a]">
            No templates yet.{" "}
            <Link to={`/m/${encodeURIComponent(messId)}/menus/templates`} className={linkClass}>
              Create a weekly menu template
            </Link>
            .
          </p>
        ) : (
          <>
            <div role="radiogroup" aria-label="Template suggested when publishing" className="space-y-2">
              {options.map((o) => {
                const on = value === o.id;
                return (
                  <button key={o.id || "none"} type="button" role="radio" aria-checked={on} onClick={() => setChoice(o.id)} className={`flex w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition-colors ${on ? "border-[#efc0b3] bg-brand-50" : "border-[#efe6da] bg-white hover:border-[#e6dccd]"}`}>
                    <span aria-hidden="true" className={`size-4 shrink-0 rounded-full ${on ? "border-[5px] border-brand-600" : "border-2 border-[#d6cbbd]"}`} />
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm font-semibold">{o.name}</strong>
                      <span className="block truncate text-xs text-[#6b6158]">{o.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {value !== current ? (
              <Button variant="primary" loading={actions.setDefaultTemplate.isPending} onClick={() => actions.setDefaultTemplate.mutate(value || null, { onSuccess: () => (setChoice(null), toast.show("success", "Default template saved.")) })}>
                Save default
              </Button>
            ) : null}
          </>
        )}
        <Link to={`/m/${encodeURIComponent(messId)}/menus/templates`} className="inline-block text-[0.8125rem] font-semibold text-brand-700 hover:underline">
          Edit templates →
        </Link>
        <ErrorNote error={actions.setDefaultTemplate.error} />
      </div>
    </Panel>
  );
}

// ── Staff ──────────────────────────────────────────────────────────────────────────────────────────────

const ROLE_LABEL: Record<StaffRole, string> = { MESSWALA: "Messwala", KITCHEN_STAFF: "Kitchen staff" };

/** The mess's messwalas and kitchen staff. Memberships are never deleted: they are deactivated and can come back. */
export function StaffPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MEMBERS_MANAGE)) {
    return (
      <Alert tone="info" title="Staff">
        Your role cannot manage staff.
      </Alert>
    );
  }
  return <Staff messId={membership.messId} />;
}

type StaffDialog = { kind: "add" } | { kind: "invite" } | { kind: "role"; member: MemberResponse } | { kind: "deactivate"; member: MemberResponse } | { kind: "reactivate"; member: MemberResponse };
type StaffFilter = "active" | "MESSWALA" | "KITCHEN_STAFF" | "disabled";

const TODAY_LOOK: Record<AttendanceStatus | "none", { text: string; dot: string }> = {
  PRESENT: { text: "Present", dot: "bg-[#3b4a7a]" },
  ABSENT: { text: "Absent", dot: "bg-brand-600" },
  ON_LEAVE: { text: "On leave", dot: "bg-[#d9a441]" },
  none: { text: "Not marked", dot: "bg-[#b8ac9e]" },
};

function Staff({ messId }: { messId: string }) {
  const { membership } = useMess();
  const members = useMembers(messId, true);
  const actions = useStaffActions(messId);
  // Today's attendance on each card: only for an active mess (attendance is not open otherwise).
  const today = useAttendanceDay(messId, undefined, membership.messStatus === "ACTIVE");
  const toast = useToast();
  const [dialog, setDialog] = useState<StaffDialog | null>(null);
  const [filter, setFilter] = useState<StaffFilter>("active");
  const done = (message: string) => {
    setDialog(null);
    toast.show("success", message);
  };
  const staff = (members.data ?? []).filter((m) => m.role !== "STUDENT");
  const active = staff.filter((s) => !s.deactivatedAt);
  const count = (role: StaffRole) => active.filter((s) => s.role === role).length;
  const shown = staff.filter((s) => (filter === "disabled" ? !!s.deactivatedAt : !s.deactivatedAt && (filter === "active" || s.role === filter)));
  const marks = new Map((today.data?.staff ?? []).map((t) => [t.memberId, t.record?.status ?? ("none" as const)]));
  const pick = (f: StaffFilter) => setFilter((now) => (now === f && f !== "active" ? "active" : f));
  const loaded = members.data !== undefined;
  const titles: Record<StaffFilter, string> = { active: "Active staff", MESSWALA: "Messwalas", KITCHEN_STAFF: "Kitchen staff", disabled: "Disabled" };

  return (
    <div className="space-y-6">
      <BillingHeader
        title="Staff"
        description="Who can open this mess in Aaharvatika, and what they can change."
        actions={
          <>
            <Button onClick={() => (actions.add.reset(), setDialog({ kind: "add" }))}>Add by email</Button>
            <Button variant="primary" onClick={() => setDialog({ kind: "invite" })}>
              <PlusIcon className="size-4" />
              Invite Kitchen Staff
            </Button>
          </>
        }
      />
      <TileRow label="Filter staff">
        <FilterTile label="Active staff" value={loaded ? active.length : undefined} hint={loaded ? `${count("MESSWALA")} messwala${count("MESSWALA") === 1 ? "" : "s"} · ${count("KITCHEN_STAFF")} kitchen` : undefined} icon={UsersIcon} tone="stone" picked={filter === "active"} onPick={() => pick("active")} />
        <FilterTile label="Messwalas" value={loaded ? count("MESSWALA") : undefined} hint="Full access" icon={ShieldIcon} tone="brand" picked={filter === "MESSWALA"} onPick={() => pick("MESSWALA")} />
        <FilterTile label="Kitchen staff" value={loaded ? count("KITCHEN_STAFF") : undefined} hint="Kitchen Today only" icon={ClipboardCheckIcon} tone="blue" picked={filter === "KITCHEN_STAFF"} onPick={() => pick("KITCHEN_STAFF")} />
        <FilterTile label="Disabled" value={loaded ? staff.length - active.length : undefined} hint="Can't sign in" icon={UserOffIcon} tone="amber" picked={filter === "disabled"} onPick={() => pick("disabled")} />
      </TileRow>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(19rem,1fr)]">
        <section aria-labelledby="staff-list-heading" className="min-w-0 space-y-3.5">
          <h2 id="staff-list-heading" className="font-display text-[1.375rem] font-semibold text-charcoal">
            {titles[filter]}
          </h2>
          {members.isPending ? (
            <ListSkeleton label="Loading staff…" rows={3} />
          ) : members.isError ? (
            <>
              <ErrorNote error={members.error} />
              <Button onClick={() => void members.refetch()}>Try again</Button>
            </>
          ) : staff.length === 0 ? (
            <EmptyState title="No staff yet" image={IMAGES.emptyStates.emptyPlate} />
          ) : shown.length === 0 ? (
            <p className="rounded-3xl border border-dashed border-[#e6ddd1] px-5 py-8 text-center text-sm text-[#6b6158]">Nobody here.</p>
          ) : (
            <ul aria-label="Staff" className="grid gap-3.5 sm:grid-cols-2">
              {shown.map((s) => {
                const mark = marks.get(s.id);
                const look = mark ? TODAY_LOOK[mark] : null;
                return (
                  <li key={s.id} aria-label={s.name} className={`flex flex-col gap-3 rounded-3xl border border-[#efe6da] px-[1.125rem] py-4 ${s.deactivatedAt ? "bg-[#faf8f5]" : "bg-white"}`}>
                    <div className="flex items-center gap-3">
                      <Avatar id={s.id} name={s.name} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-charcoal">{s.name}</p>
                        <p className="truncate text-[0.8125rem] text-[#6b6158]">{s.email}</p>
                      </div>
                      <Pill tone={s.deactivatedAt ? "stone" : s.role === "MESSWALA" ? "due" : "blue"}>{s.deactivatedAt ? "Disabled" : ROLE_LABEL[s.role as StaffRole]}</Pill>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 border-t border-[#f3ece2] pt-3">
                      <span className="mr-auto inline-flex items-center gap-1.5 text-[0.8125rem] font-medium text-[#5b524a]">
                        {look && !s.deactivatedAt ? (
                          <>
                            <span aria-hidden="true" className={`size-2 rounded-full ${look.dot}`} />
                            <span className="sr-only">Today: </span>
                            {look.text}
                          </>
                        ) : s.deactivatedAt ? (
                          <span className="text-[#6b6158]">{ROLE_LABEL[s.role as StaffRole]}</span>
                        ) : null}
                      </span>
                      {s.deactivatedAt ? (
                        <Button size="xs" onClick={() => (actions.reactivate.reset(), setDialog({ kind: "reactivate", member: s }))}>
                          Reactivate…
                        </Button>
                      ) : (
                        <>
                          <Button size="xs" variant="ghost" onClick={() => (actions.changeRole.reset(), setDialog({ kind: "role", member: s }))}>
                            Change role
                          </Button>
                          <Button size="xs" variant="ghost" className="text-brand-700" onClick={() => (actions.deactivate.reset(), setDialog({ kind: "deactivate", member: s }))}>
                            Disable
                          </Button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="space-y-5">
          <PendingStaffInvitations messId={messId} />
          <Panel title="Who can do what" tone="cream">
            <div className="space-y-3.5">
              <div className="flex gap-3">
                <span aria-hidden="true" className="grid size-[2.125rem] shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
                  <ShieldIcon className="size-[1.0625rem]" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Messwala</p>
                  <p className="mt-0.5 text-[0.8125rem] leading-relaxed text-[#5b524a]">Full access: billing, expenses, staff, WhatsApp. A mess always keeps at least one active messwala.</p>
                </div>
              </div>
              <div className="flex gap-3">
                <span aria-hidden="true" className="grid size-[2.125rem] shrink-0 place-items-center rounded-xl bg-[#eef0f7] text-[#3b4a7a]">
                  <ClipboardCheckIcon className="size-[1.0625rem]" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Kitchen staff</p>
                  <p className="mt-0.5 text-[0.8125rem] leading-relaxed text-[#5b524a]">Kitchen Today: serving meals, checking passes, reporting shortages.</p>
                </div>
              </div>
            </div>
          </Panel>
        </aside>
      </div>

      {dialog?.kind === "invite" ? <InviteKitchenStaffDialog messId={messId} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "add" ? <AddStaffDialog pending={actions.add.isPending} error={actions.add.error} onClose={() => setDialog(null)} onSave={(v) => actions.add.mutate(v, { onSuccess: (m) => done(`${m.name} added as ${ROLE_LABEL[v.role].toLowerCase()}.`) })} /> : null}
      {dialog?.kind === "role" ? (
        <RoleDialog
          title={`Change ${dialog.member.name}'s role`}
          initial={dialog.member.role === "MESSWALA" ? "KITCHEN_STAFF" : "MESSWALA"}
          pending={actions.changeRole.isPending}
          error={actions.changeRole.error}
          submitLabel="Change role"
          onClose={() => setDialog(null)}
          onSave={(role) => actions.changeRole.mutate({ id: dialog.member.id, role }, { onSuccess: () => done("Role changed.") })}
        />
      ) : null}
      {dialog?.kind === "reactivate" ? (
        <RoleDialog
          title={`Reactivate ${dialog.member.name}`}
          initial={dialog.member.role === "MESSWALA" ? "MESSWALA" : "KITCHEN_STAFF"}
          pending={actions.reactivate.isPending}
          error={actions.reactivate.error}
          submitLabel="Reactivate"
          onClose={() => setDialog(null)}
          onSave={(role) => actions.reactivate.mutate({ id: dialog.member.id, role }, { onSuccess: () => done("Membership reactivated.") })}
        />
      ) : null}
      {dialog?.kind === "deactivate" ? (
        <ConfirmDialog
          title={`Disable ${dialog.member.name}?`}
          confirmLabel="Disable"
          tone="danger"
          pending={actions.deactivate.isPending}
          error={actions.deactivate.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.deactivate.mutate(dialog.member.id, { onSuccess: () => done("Staff member disabled.") })}
        >
          <p>They lose access to this mess at once. The membership and its history are kept, and it can be reactivated later.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function AddStaffDialog({ pending, error, onClose, onSave }: { pending: boolean; error: unknown; onClose: () => void; onSave: (v: { email: string; role: StaffRole }) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("KITCHEN_STAFF");
  const [fieldError, setFieldError] = useState<string | null>(null);
  return (
    <FormDialog
      title="Add staff"
      onClose={onClose}
      pending={pending}
      error={error}
      submitLabel="Add"
      onSubmit={() => {
        if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setFieldError("Enter their account email");
        setFieldError(null);
        onSave({ email: email.trim().toLowerCase(), role });
      }}
    >
      <p>They need an Aaharvatika account first: ask them to create one with this email.</p>
      <TextInput label="Email" type="text" value={email} onChange={setEmail} error={fieldError} />
      <Select label="Role" value={role} onChange={(v) => setRole(v as StaffRole)} options={[{ value: "KITCHEN_STAFF", label: "Kitchen staff" }, { value: "MESSWALA", label: "Messwala (full access)" }]} />
      <p className="text-xs text-slate-600">One account can be kitchen staff of one mess only.</p>
    </FormDialog>
  );
}

function RoleDialog({ title, initial, pending, error, submitLabel, onClose, onSave }: { title: string; initial: StaffRole; pending: boolean; error: unknown; submitLabel: string; onClose: () => void; onSave: (role: StaffRole) => void }) {
  const [role, setRole] = useState<StaffRole>(initial);
  return (
    <FormDialog title={title} onClose={onClose} pending={pending} error={error} submitLabel={submitLabel} onSubmit={() => onSave(role)}>
      <Select label="Role" value={role} onChange={(v) => setRole(v as StaffRole)} options={[{ value: "KITCHEN_STAFF", label: "Kitchen staff" }, { value: "MESSWALA", label: "Messwala (full access)" }]} />
      <p className="text-xs text-slate-600">You cannot change your own role, and a mess always keeps at least one active messwala.</p>
    </FormDialog>
  );
}

// ── CSV import ─────────────────────────────────────────────────────────────────────────────────────────

/** The file's text (FileReader works in every browser we support, including older ones without Blob.text()). */
function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

const STATUS_TONE = { ENROLLED: "success", SKIPPED: "warning", FAILED: "danger" } as const;

/**
 * Bulk enrollment from a CSV file (name, phone). The browser only reads the file; the server validates and enrolls
 * every row on its own with the single-enrollment rules, and reports each row. Larger files go in parts of 500.
 */
export function StudentImportPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_MANAGE)) {
    return (
      <Alert tone="info" title="Import students">
        Your role cannot add students.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        Students can be added once this mess is active.
      </Alert>
    );
  }
  return <Import messId={membership.messId} />;
}

function Import({ messId }: { messId: string }) {
  const actions = useStudentSetupActions(messId);
  const fileId = useId();
  const [parsed, setParsed] = useState<ReturnType<typeof parseStudentCsv> | null>(null);
  const [fileName, setFileName] = useState("");
  const [results, setResults] = useState<ImportStudentsResponse | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [show, setShow] = useState<"all" | "SKIPPED" | "FAILED">("all");

  async function readFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setResults(null);
    setFailure(null);
    if (!file) return setParsed(null);
    setFileName(file.name);
    setParsed(parseStudentCsv(await readText(file)));
  }

  async function run() {
    if (!parsed || parsed.rows.length === 0) return;
    setFailure(null);
    const all: ImportRowResult[] = [];
    try {
      for (let i = 0; i < parsed.rows.length; i += MAX_IMPORT_ROWS) {
        setProgress(`Importing rows ${i + 1}–${Math.min(i + MAX_IMPORT_ROWS, parsed.rows.length)} of ${parsed.rows.length}…`);
        const part = await actions.importRows.mutateAsync({ rows: parsed.rows.slice(i, i + MAX_IMPORT_ROWS) });
        all.push(...part.results);
      }
    } catch (err) {
      setFailure(err);
    } finally {
      setProgress(null);
    }
    const rows = [...parsed.problems, ...all].sort((a, b) => a.line - b.line);
    setResults({
      results: rows,
      totals: { enrolled: rows.filter((r) => r.status === "ENROLLED").length, skipped: rows.filter((r) => r.status === "SKIPPED").length, failed: rows.filter((r) => r.status === "FAILED").length },
    });
  }

  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(STUDENT_CSV_TEMPLATE)}`;
  const shown = results?.results.filter((r) => show === "all" || r.status === show) ?? [];
  return (
    <div className="space-y-5">
      <nav aria-label="Students" className="text-sm">
        <Link to={`/m/${encodeURIComponent(messId)}/students`} className={backLinkClass} aria-label="Back to All students" title="Back to All students">
          <ArrowLeftIcon className="size-4" />
        </Link>
      </nav>
      <PageHeader eyebrow="Students" title="Import students from a CSV file" description="One row per student: name and Indian mobile number." />
      <div className={`${cardClass} space-y-4 p-5`}>
        <p className="text-sm">
          <a href={template} download="aaharvatika-students-template.csv" className={linkClass}>
            Download the CSV template
          </a>{" "}
          — columns <code>name</code> and <code>phone</code>, for example <code>Ravi Kumar,98765 43210</code>.
        </p>
        <div>
          <label htmlFor={fileId} className={labelClass}>
            CSV file
          </label>
          <input id={fileId} type="file" accept=".csv,text/csv" onChange={(e) => void readFile(e)} className={`${inputClass} py-2`} />
        </div>
        {parsed ? (
          parsed.error ? (
            <Alert tone="error">{parsed.error}</Alert>
          ) : (
            <p className="text-sm text-slate-700">
              {fileName}: {parsed.rows.length} student row{parsed.rows.length === 1 ? "" : "s"} to import
              {parsed.problems.length > 0 ? `, ${parsed.problems.length} unreadable` : ""}.
            </p>
          )
        ) : null}
        <Button variant="primary" disabled={!parsed || !!parsed.error || parsed.rows.length === 0 || progress !== null} loading={progress !== null} onClick={() => void run()}>
          Import students
        </Button>
        {progress ? <p role="status" className="text-sm text-slate-600">{progress}</p> : null}
        <ErrorNote error={failure} />
      </div>
      {results ? (
        <section aria-label="Import results" className={`${cardClass} p-5`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">
              <span className="font-semibold text-success-700">{results.totals.enrolled} enrolled</span> · <span className="font-semibold">{results.totals.skipped} skipped</span> ·{" "}
              <span className="font-semibold text-red-700">{results.totals.failed} failed</span>
            </p>
            <select aria-label="Show rows" value={show} onChange={(e) => setShow(e.target.value as typeof show)} className={`${inputClass} w-auto`}>
              <option value="all">All rows</option>
              <option value="SKIPPED">Skipped</option>
              <option value="FAILED">Failed</option>
            </select>
          </div>
          <ul aria-label="Rows" className="max-h-[28rem] divide-y divide-line overflow-auto text-sm">
            {shown.map((r) => (
              <li key={`${r.line}-${r.code}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="w-16 text-slate-600">Line {r.line}</span>
                <Badge tone={STATUS_TONE[r.status]}>{r.status === "ENROLLED" ? "Enrolled" : r.status === "SKIPPED" ? "Skipped" : "Failed"}</Badge>
                <span>{r.message}</span>
                {r.studentId ? (
                  <Link to={`/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(r.studentId)}`} className={`${linkClass} ml-auto text-xs`}>
                    View student
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
