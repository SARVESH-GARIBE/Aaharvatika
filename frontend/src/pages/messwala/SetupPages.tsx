import {
  MAX_IMPORT_ROWS,
  PERMISSIONS,
  serviceWindowRequestSchema,
  type ImportRowResult,
  type ImportStudentsResponse,
  type MealTypeResponse,
  type MemberResponse,
  type StaffRole,
} from "@aaharvatika/shared";
import { useId, useState, type ChangeEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { FormDialog, Section, Select, TextInput } from "../../features/billing/ui";
import { parseStudentCsv, STUDENT_CSV_TEMPLATE } from "../../features/mess/csv";
import { useMembers, useMenuSettings, useSetupActions, useStaffActions, useStudentSetupActions } from "../../features/mess/mess.queries";
import { useAllMealTypes } from "../../features/publishing/publishing.queries";
import { ArrowDownIcon, ArrowUpIcon } from "../../components/ui/icons";
import { useTemplates } from "../../features/templates/templates.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";
import { timeZoneOptions } from "../OnboardingPages";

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
 * Everything a new mess configures before it runs: approval status, time zone, meal types and their service
 * times, and the default menu template. Works while the mess is PENDING approval (the server allows setup then).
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
  return <Setup messId={membership.messId} status={membership.messStatus} messName={membership.messName} />;
}

function Setup({ messId, status, messName }: { messId: string; status: "PENDING" | "ACTIVE" | "SUSPENDED"; messName: string }) {
  const types = useAllMealTypes(messId);
  const actions = useSetupActions(messId);
  const toast = useToast();
  const [zone, setZone] = useState<string | null>(null);
  const [newType, setNewType] = useState("");
  const [timing, setTiming] = useState<MealTypeResponse | null>(null);
  const [renaming, setRenaming] = useState<MealTypeResponse | null>(null);
  const zoneId = useId();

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
  const zoneValue = zone ?? t.timeZone;
  const windowsExist = t.items.some((i) => i.currentWindow || i.upcomingWindows.length > 0);
  // The order meals are shown in everywhere (menus, kitchen, Today). Only active types are ordered.
  const active = t.items.filter((i) => !i.archived);
  const move = (id: string, by: -1 | 1) => {
    const ids = active.map((i) => i.id);
    const at = ids.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to] as string, ids[at] as string];
    actions.reorderMealTypes.mutate(ids);
  };
  const missingTimes = t.items.filter((i) => !i.archived && !i.currentWindow && i.upcomingWindows.length === 0);

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Mess" title="Mess setup" description={`${messName}: time zone, meals and their service times, and the default menu template.`} />

      {status === "PENDING" ? (
        <Alert tone="warning" title="Waiting for approval">
          The Aaharvatika operator reviews and approves new messes. Meanwhile you can finish this setup, add kitchen staff, and prepare menu templates and billing plans.
          Students can be added once the mess is approved.
        </Alert>
      ) : (
        <Alert tone="success" title="This mess is approved and active" />
      )}

      <Section title="Time zone">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64">
            <label htmlFor={zoneId} className={labelClass}>
              Mess time zone
            </label>
            <select id={zoneId} value={zoneValue} onChange={(e) => setZone(e.target.value)} className={inputClass} disabled={windowsExist}>
              {[t.timeZone, ...timeZoneOptions().filter((z) => z !== t.timeZone)].map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </div>
          {!windowsExist ? (
            <Button
              loading={actions.setTimeZone.isPending}
              disabled={zoneValue === t.timeZone}
              onClick={() => actions.setTimeZone.mutate(zoneValue, { onSuccess: () => (setZone(null), toast.show("success", `Time zone set to ${zoneValue}.`)) })}
            >
              Save time zone
            </Button>
          ) : null}
        </div>
        <p className="mt-2 text-xs text-slate-600">
          {windowsExist ? "Fixed: this mess already has service times or menus, which are written in this zone." : "Set it before the first service times: it cannot change afterwards."}
        </p>
        <ErrorNote error={actions.setTimeZone.error} />
      </Section>

      <Section title="Meals and service times">
        {missingTimes.length > 0 ? (
          <Alert tone="info" className="mb-3">
            Set the service times of {missingTimes.map((m) => m.name).join(", ")}: menus can be published, and students can collect, only for meals with times.
          </Alert>
        ) : null}
        <ul aria-label="Meal types" className="divide-y divide-line text-sm">
          {t.items.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3">
              {!m.archived && active.length > 1 ? (
                <span className="flex gap-1">
                  <Button size="xs" variant="ghost" aria-label={`Move ${m.name} up`} disabled={active[0]?.id === m.id || actions.reorderMealTypes.isPending} onClick={() => move(m.id, -1)}>
                    <ArrowUpIcon className="size-4" />
                  </Button>
                  <Button size="xs" variant="ghost" aria-label={`Move ${m.name} down`} disabled={active.at(-1)?.id === m.id || actions.reorderMealTypes.isPending} onClick={() => move(m.id, 1)}>
                    <ArrowDownIcon className="size-4" />
                  </Button>
                </span>
              ) : null}
              <span className="font-semibold">{m.name}</span>
              {m.archived ? <Badge tone="neutral">Archived</Badge> : null}
              <span className="text-slate-700">
                {m.currentWindow ? `${m.currentWindow.startsAt}–${m.currentWindow.endsAt}` : "No service time"}
                {m.upcomingWindows.map((w) => ` · from ${w.effectiveFrom}: ${w.startsAt}–${w.endsAt}`).join("")}
              </span>
              <span className="ml-auto flex flex-wrap gap-2">
                {!m.archived ? (
                  <>
                    <Button size="xs" onClick={() => (actions.setServiceWindow.reset(), setTiming(m))}>
                      Set times…
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => (actions.renameMealType.reset(), setRenaming(m))}>
                      Rename…
                    </Button>
                  </>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost"
                  loading={actions.archiveMealType.isPending && actions.archiveMealType.variables?.id === m.id}
                  onClick={() => actions.archiveMealType.mutate({ id: m.id, archived: !m.archived }, { onSuccess: () => toast.show("success", m.archived ? `${m.name} restored.` : `${m.name} archived.`) })}
                >
                  {m.archived ? "Restore" : "Archive"}
                </Button>
              </span>
            </li>
          ))}
        </ul>
        <ErrorNote error={actions.archiveMealType.error} />
        <ErrorNote error={actions.reorderMealTypes.error} />
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newType.trim()) return;
            actions.createMealType.mutate(newType.trim(), { onSuccess: () => (setNewType(""), toast.show("success", "Meal type added. Set its service times next.")) });
          }}
        >
          <div className="min-w-56 flex-1">
            <TextInput label="Add a meal type" value={newType} onChange={setNewType} placeholder="e.g. Evening snacks" />
          </div>
          <Button type="submit" loading={actions.createMealType.isPending}>
            Add
          </Button>
        </form>
        <ErrorNote error={actions.createMealType.error} />
      </Section>

      <DefaultTemplate messId={messId} />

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
      <TextInput label="From" type="date" value={effectiveFrom} onChange={setEffectiveFrom} hint="New times apply from this date. Days already started, and meals whose menu is locked, keep their times." error={fieldError} />
    </FormDialog>
  );
}

function RenameMealTypeDialog({ meal, pending, error, onClose, onSave }: { meal: MealTypeResponse; pending: boolean; error: unknown; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(meal.name);
  return (
    <FormDialog title={`Rename ${meal.name}`} onClose={onClose} pending={pending} error={error} submitLabel="Rename" onSubmit={() => name.trim() && onSave(name.trim())}>
      <TextInput label="Name" value={name} onChange={setName} hint="Published menus keep the name they were published with." />
    </FormDialog>
  );
}

function DefaultTemplate({ messId }: { messId: string }) {
  const settings = useMenuSettings(messId);
  const templates = useTemplates(messId, false);
  const actions = useSetupActions(messId);
  const toast = useToast();
  const [choice, setChoice] = useState<string | null>(null);
  if (settings.isPending || templates.isPending) return <ListSkeleton label="Loading menu settings…" rows={1} />;
  if (settings.isError || templates.isError) return <ErrorNote error={settings.error ?? templates.error} />;
  const current = settings.data.defaultTemplateId ?? "";
  const value = choice ?? current;
  return (
    <Section title="Default menu template">
      {templates.data.items.length === 0 ? (
        <p className="text-sm text-slate-600">
          No templates yet.{" "}
          <Link to={`/m/${encodeURIComponent(messId)}/menus/templates`} className={linkClass}>
            Create a weekly menu template
          </Link>
          .
        </p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64">
            <Select label="Template suggested when publishing" value={value} onChange={setChoice} options={[{ value: "", label: "None" }, ...templates.data.items.map((x) => ({ value: x.id, label: x.name }))]} />
          </div>
          <Button
            disabled={value === current}
            loading={actions.setDefaultTemplate.isPending}
            onClick={() => actions.setDefaultTemplate.mutate(value || null, { onSuccess: () => (setChoice(null), toast.show("success", "Default template saved.")) })}
          >
            Save
          </Button>
        </div>
      )}
      <ErrorNote error={actions.setDefaultTemplate.error} />
    </Section>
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

type StaffDialog = { kind: "add" } | { kind: "role"; member: MemberResponse } | { kind: "deactivate"; member: MemberResponse } | { kind: "reactivate"; member: MemberResponse };

function Staff({ messId }: { messId: string }) {
  const members = useMembers(messId, true);
  const actions = useStaffActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<StaffDialog | null>(null);
  const done = (message: string) => {
    setDialog(null);
    toast.show("success", message);
  };
  const staff = (members.data ?? []).filter((m) => m.role !== "STUDENT");
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Mess"
        title="Staff"
        description="Messwalas run the mess. Kitchen staff see published menus and scan meal passes; they never see students' phone numbers or the student list."
        actions={
          <Button variant="primary" onClick={() => (actions.add.reset(), setDialog({ kind: "add" }))}>
            Add staff
          </Button>
        }
      />
      {members.isPending ? (
        <ListSkeleton label="Loading staff…" rows={3} />
      ) : members.isError ? (
        <>
          <ErrorNote error={members.error} />
          <Button onClick={() => void members.refetch()}>Try again</Button>
        </>
      ) : staff.length === 0 ? (
        <EmptyState title="No staff yet" />
      ) : (
        <ul aria-label="Staff" className="divide-y divide-line rounded-lg border border-line bg-white shadow-card">
          {staff.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-sm">
              <span className="font-semibold">{s.name}</span>
              <span className="text-slate-600">{s.email}</span>
              <Badge tone={s.role === "MESSWALA" ? "brand" : "info"}>{ROLE_LABEL[s.role as StaffRole]}</Badge>
              {s.deactivatedAt ? <Badge tone="neutral">Deactivated</Badge> : null}
              <span className="ml-auto flex flex-wrap gap-2">
                {s.deactivatedAt ? (
                  <Button size="xs" onClick={() => (actions.reactivate.reset(), setDialog({ kind: "reactivate", member: s }))}>
                    Reactivate…
                  </Button>
                ) : (
                  <>
                    <Button size="xs" onClick={() => (actions.changeRole.reset(), setDialog({ kind: "role", member: s }))}>
                      Change role…
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => (actions.deactivate.reset(), setDialog({ kind: "deactivate", member: s }))}>
                      Deactivate…
                    </Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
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
          title={`Deactivate ${dialog.member.name}?`}
          confirmLabel="Deactivate"
          tone="danger"
          pending={actions.deactivate.isPending}
          error={actions.deactivate.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.deactivate.mutate(dialog.member.id, { onSuccess: () => done("Membership deactivated.") })}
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
      <Alert tone="warning" title="Waiting for approval">
        Students can be added once this mess has been approved.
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
        <Link to={`/m/${encodeURIComponent(messId)}/students`} className={linkClass}>
          ← All students
        </Link>
      </nav>
      <PageHeader eyebrow="Students" title="Import students from a CSV file" description="One row per student: name and Indian mobile number. Rows are checked one by one; a bad row never stops the others, and nobody is enrolled twice." />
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
