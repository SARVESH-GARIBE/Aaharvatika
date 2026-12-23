import { DEMO_IMPORT_CATEGORIES, DEMO_IMPORT_LIMITS, DEMO_IMPORT_MODULES, type DemoImportCategory, type DemoImportModule, type DemoImportPreview, type DemoImportResult, type DemoRecordState } from "@aaharvatika/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, linkClass } from "../../components/ui/styles";
import { formatPaise } from "../../features/billing/money";
import { confirmDemoImport, fileToBase64, previewDemoImport, useDemoImportStatus, type ImportBatch } from "../../features/demo-import/demo-import.api";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const LABELS: Record<DemoImportModule, string> = { students: "Students", attendance: "Attendance", payments: "Fees and payments", menus: "Weekly menu", expenses: "Expenses", inventory: "Inventory" };
const STATE_TEXT: Record<DemoRecordState, string> = { NEW: "New", DUPLICATE: "Already there", ERROR: "Error" };
const ALERT_TEXT = { LOW_STOCK: "Low stock", EXPIRING_SOON: "Expiring soon", OK: "OK" } as const;
const stateClass = (s: DemoRecordState) => (s === "ERROR" ? "text-danger-700 font-medium" : s === "DUPLICATE" ? "text-slate-500" : "text-brand-700");

interface Chosen {
  id: number;
  name: string;
  size: number;
  data: string;
}
interface Options {
  skipInvalid: boolean;
  includeFutureAttendance: boolean;
}
type Mapping = ImportBatch["mapping"];
const ACCEPT = ".csv,.xlsx,.ods,.zip,.pdf,text/csv,application/zip,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet";
const CATEGORY_TEXT: Record<DemoImportCategory, string> = { students: "Students", attendance: "Attendance", fees_payments: "Fees and payments", menu: "Menu", expenses: "Expenses", inventory: "Inventory" };
const formatOfName = (name: string) => ({ pdf: "PDF", csv: "CSV", xlsx: "XLSX", ods: "ODS", zip: "ZIP" })[name.toLowerCase().split(".").pop() ?? ""] ?? "Unsupported";
const warningsOf = (p: DemoImportPreview, m: DemoImportModule) => p.issues.filter((i) => i.severity === "WARNING" && i.module === m).length;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
let nextId = 1;

/** Imports a dataset into this mess: choose files, check what was found, and write only after one confirmation. */
export function DemoImportPage() {
  const { membership } = useMess();
  return <ImportWorkflow messId={membership.messId} />;
}

/** The whole workflow. `embedded`: shown inside another page (the student CSV import), with no page header of its own. */
export function ImportWorkflow({ messId, embedded = false }: { messId: string; embedded?: boolean }) {
  const status = useDemoImportStatus(messId);
  const client = useQueryClient();
  const [files, setFiles] = useState<Chosen[]>([]);
  const [mapping, setMapping] = useState<Mapping>({});
  const [options, setOptions] = useState<Options>({ skipInvalid: false, includeFutureAttendance: true });
  const [preview, setPreview] = useState<DemoImportPreview | null>(null);
  const [result, setResult] = useState<DemoImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(0);

  const batch = (): ImportBatch => ({ files: files.map(({ name, data }) => ({ name, data })), mapping, ...options });
  const read = useMutation({
    mutationFn: ({ body }: { body: ImportBatch; token: number }) => previewDemoImport(messId, body),
    onSuccess: (p, v) => {
      if (v.token === latest.current) setPreview(p); // an older answer must not replace a newer one
    },
  });
  const run = useMutation({
    mutationFn: () => confirmDemoImport(messId, batch()),
    onSuccess: async (r) => {
      setResult(r);
      setPreview(null);
      // Every list the import fills (students, billing, attendance, expenses, inventory, menus) is read again.
      await client.invalidateQueries();
    },
  });
  // Whatever changes the batch is checked again, so what is shown is always what a confirmation would write. Nothing is saved.
  useEffect(() => {
    if (files.length === 0 || result) return;
    latest.current += 1;
    read.mutate({ body: { files: files.map(({ name, data }) => ({ name, data })), mapping, ...options }, token: latest.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, mapping, options]);

  const reset = () => {
    latest.current += 1;
    setFiles([]);
    setMapping({});
    setPreview(null);
    setResult(null);
    setReadError(null);
    read.reset();
    run.reset();
    setOptions({ skipInvalid: false, includeFutureAttendance: true });
  };
  const add = async (picked: File[]) => {
    run.reset();
    setReadError(null);
    const fresh: Chosen[] = [];
    for (const f of picked) {
      try {
        fresh.push({ id: nextId++, name: f.name, size: f.size, data: await fileToBase64(f) });
      } catch {
        setReadError(`${f.name} could not be read`);
      }
    }
    if (fresh.length) {
      setPreview(null);
      setFiles((all) => [...all, ...fresh]);
    }
  };
  const remove = (id: number) => {
    setPreview(null);
    setMapping({});
    setFiles((all) => all.filter((f) => f.id !== id));
    if (files.length === 1) reset();
  };

  if (status.isPending) return <ListSkeleton label="Checking demo import…" rows={1} />;
  if (!status.data?.enabled || !status.data.eligible) {
    if (embedded) return null;
    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <PageHeader title="Import Full Mess Dataset" />
        <EmptyState title="Demo data import is not available here">
          {status.data?.enabled ? "This mess is not set up as a demo mess, so nothing can be imported into it." : "Demo import is switched off on this server."}
        </EmptyState>
      </div>
    );
  }

  const busy = read.isPending || run.isPending;
  return (
    <div className={embedded ? "space-y-5" : "mx-auto max-w-5xl space-y-5"}>
      {embedded ? <h2 className="text-lg font-semibold">Import Full Mess Dataset</h2> : <PageHeader title="Import Full Mess Dataset" description="Students, attendance, fees and payments, menu, expenses and inventory in one import" />}
      <Alert tone="info" title="Supports CSV, XLSX, ODS, ZIP and PDF">
        <p>
          Choose one or several files: several CSV files together, an Excel (XLSX) or OpenDocument (ODS) workbook with a sheet for each category, a ZIP of those, or a demo PDF. All six categories are handled here:
          students, attendance, fees and payments, menu, expenses and inventory. They are added to <strong>this mess</strong> only. Nothing is sent to anyone: no WhatsApp message, payment request or UPI transfer.
        </p>
        <p className="mt-2">
          <strong>No mobile numbers are needed.</strong> The app requires a phone number for every student, so each imported QA student gets a fictional placeholder number that cannot receive messages. Real students need a real number: use <em>Import Students (Name + Mobile Number CSV)</em> for them.
        </p>
      </Alert>

      {result ? <Summary result={result} base={`/m/${encodeURIComponent(messId)}`} again={reset} /> : (
        <>
          <section className={`${cardClass} space-y-3 p-4 sm:p-5`}>
            <h2 className="text-base font-semibold">1. Add your files</h2>
            <input
              ref={input}
              type="file"
              multiple
              accept={ACCEPT}
              aria-label="Demo data file"
              className="sr-only"
              onChange={(e) => {
                const picked = [...(e.target.files ?? [])];
                e.target.value = "";
                if (picked.length) void add(picked);
              }}
            />
            <div
              data-testid="drop-zone"
              onDragOver={(e) => (e.preventDefault(), setDragging(true))}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!busy) void add([...e.dataTransfer.files]);
              }}
              className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm ${dragging ? "border-brand-600 bg-brand-50" : "border-line"}`}
            >
              <p className="text-slate-600">Drop files here, or</p>
              <Button onClick={() => input.current?.click()} disabled={busy}>
                {files.length ? "Add more files" : "Choose files"}
              </Button>
              <p className="text-xs text-slate-500">CSV, XLSX, ODS, ZIP or one PDF. Up to {DEMO_IMPORT_LIMITS.maxFiles} files, {DEMO_IMPORT_LIMITS.maxTotalBytes / 1024 / 1024} MB together.</p>
            </div>
            {readError ? <Alert tone="error">{readError}</Alert> : null}
            {files.length ? <FileList files={files} preview={preview} busy={busy} onRemove={remove} /> : null}
            {read.isPending ? <p role="status" className="text-sm text-slate-600">Reading and checking the files…</p> : null}
            {read.isError ? <Alert tone="error" title="These files could not be checked">{describeError(read.error).message}</Alert> : null}
          </section>

          {preview && preview.files.some((f) => f.tables.length > 0) ? <Detected preview={preview} mapping={mapping} onMapping={setMapping} busy={busy} /> : null}

          {preview ? (
            <PreviewView
              preview={preview}
              options={options}
              onOptions={setOptions}
              busy={busy}
              error={run.error}
              onConfirm={() => run.mutate()}
              onCancel={reset}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function FileList({ files, preview, busy, onRemove }: { files: Chosen[]; preview: DemoImportPreview | null; busy: boolean; onRemove: (id: number) => void }) {
  return (
    <ul aria-label="Chosen files" className="divide-y divide-line rounded-xl border border-line text-sm">
      {files.map((f, i) => {
        const found = preview?.files[i];
        return (
          <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <span className="font-medium">{f.name}</span>
            <span className="text-xs text-slate-600">{formatOfName(f.name)} · {kb(f.size)}</span>
            {found?.duplicateOf ? <span className="text-xs text-amber-700">Same file as {found.duplicateOf}</span> : null}
            <span className="flex flex-wrap gap-1 text-xs">
              {found?.tables.map((t) => (
                <span key={t.key} className={`rounded-md border px-1.5 py-0.5 ${t.category ? "border-brand-600 text-brand-700" : "border-line text-slate-600"}`}>
                  {t.label.includes("›") ? `${t.label.split("›")[1]!.trim()}: ` : ""}
                  {t.category ? CATEGORY_TEXT[t.category] : "Not recognised"}
                </span>
              ))}
              {found?.format === "pdf" ? <span className="rounded-md border border-brand-600 px-1.5 py-0.5 text-brand-700">Demo PDF</span> : null}
            </span>
            <Button size="xs" className="ml-auto" disabled={busy} onClick={() => onRemove(f.id)} aria-label={`Remove ${f.name}`}>
              Remove
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** What each file or sheet was taken to be, with its column mapping open to correction. */
function Detected({ preview, mapping, onMapping, busy }: { preview: DemoImportPreview; mapping: Mapping; onMapping: (m: Mapping) => void; busy: boolean }) {
  const tables = preview.files.flatMap((f) => f.tables);
  const set = (key: string, patch: { category?: DemoImportCategory | null; field?: string; header?: string | null }) => {
    const current = mapping[key] ?? {};
    const columns = patch.field !== undefined ? { ...current.columns, [patch.field]: patch.header ?? null } : patch.category !== undefined ? {} : current.columns;
    onMapping({ ...mapping, [key]: { ...(patch.category !== undefined ? { category: patch.category } : "category" in current ? { category: current.category } : {}), ...(columns && Object.keys(columns).length ? { columns } : {}) } });
  };
  return (
    <section aria-label="Detected data" className={`${cardClass} space-y-3 p-4 sm:p-5`}>
      <h2 className="text-base font-semibold">What was found in your files</h2>
      <p className="text-sm text-slate-600">Check each file or sheet is the right kind of data and each field has the right column. Change anything that is wrong; the check below updates.</p>
      <ul className="space-y-2">
        {tables.map((t) => (
          <li key={t.key}>
            <details className="rounded-xl border border-line" open={t.category === null || t.columns.some((c) => c.required && c.header === null)}>
              <summary className="cursor-pointer px-3 py-2 text-sm">
                <span className="font-medium">{t.label}</span> · {t.rows} rows · {t.category ? CATEGORY_TEXT[t.category] : "Not recognised"}
                {t.detectedBy === "chosen" ? " (chosen by you)" : ""}
                {t.columns.some((c) => c.required && c.header === null) ? <span className="text-danger-700"> · a column is missing</span> : null}
              </summary>
              <div className="space-y-2 px-3 pb-3 text-sm">
                <label className="flex flex-wrap items-center gap-2">
                  <span className="w-28 text-slate-600">This holds</span>
                  <select aria-label={`Category of ${t.label}`} value={t.category ?? ""} disabled={busy} className="rounded-lg border border-line px-2 py-1" onChange={(e) => set(t.key, { category: (e.target.value || null) as DemoImportCategory | null })}>
                    <option value="">Leave out</option>
                    {DEMO_IMPORT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_TEXT[c]}
                      </option>
                    ))}
                  </select>
                </label>
                {t.columns.map((c) => (
                  <label key={c.field} className="flex flex-wrap items-center gap-2">
                    <span className="w-28 text-slate-600">{c.field}{c.required ? " *" : ""}</span>
                    <select aria-label={`${c.field} column of ${t.label}`} value={c.header ?? ""} disabled={busy} className="rounded-lg border border-line px-2 py-1" onChange={(e) => set(t.key, { field: c.field, header: e.target.value || null })}>
                      <option value="">{c.required ? "Not chosen" : "None (default)"}</option>
                      {t.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PreviewView({ preview, options, onOptions, busy, error, onConfirm, onCancel }: { preview: DemoImportPreview; options: Options; onOptions: (o: Options) => void; busy: boolean; error: unknown; onConfirm: () => void; onCancel: () => void }) {
  const errors = preview.issues.filter((i) => i.severity === "ERROR");
  const warnings = preview.issues.filter((i) => i.severity === "WARNING");
  const total = DEMO_IMPORT_MODULES.reduce((n, m) => n + preview.counts[m].new, 0);
  const details = error instanceof ApiError && Array.isArray((error.details as { issues?: unknown } | undefined)?.issues) ? ((error.details as { issues: { message: string }[] }).issues) : [];
  return (
    <section aria-label="Preview" className={`${cardClass} space-y-4 p-4 sm:p-5`}>
      <h2 className="text-base font-semibold">2. Check what will be imported</h2>
      <p className="text-sm text-slate-600">
        Nothing is saved until you click Confirm Import.
      </p>
      <dl className="grid gap-x-6 gap-y-1 rounded-xl border border-line p-3 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-slate-600">Selected mess</dt>
        <dd>
          <strong>{preview.target.messName}</strong> <span className="break-all text-xs text-slate-600">ID {preview.target.messId}</span>
        </dd>
        <dt className="text-slate-600">Billing period</dt>
        <dd>
          <strong>{preview.pdf.period}</strong> ({preview.pdf.month}), fee {formatPaise(preview.pdf.monthlyFeePaise)} a month
        </dd>
        <dt className="text-slate-600">File</dt>
        <dd>{preview.source === "files" ? `${preview.files.length} ${preview.files.length === 1 ? "file" : "files"}` : `PDF for ${preview.pdf.messName}`}</dd>
        <dt className="text-slate-600">Fees</dt>
        <dd>
          Due {formatPaise(preview.totals.feesDuePaise)} · simulated cash collected <strong>{formatPaise(preview.totals.collectedPaise)}</strong> · pending <strong>{formatPaise(preview.totals.pendingPaise)}</strong>
        </dd>
        <dt className="text-slate-600">Expenses</dt>
        <dd>
          <strong>{formatPaise(preview.totals.expensesPaise)}</strong>
        </dd>
      </dl>

      <div className="grid gap-2 sm:grid-cols-3">
        {DEMO_IMPORT_MODULES.map((m) => {
          const c = preview.counts[m];
          return (
            <div key={m} className="rounded-xl border border-line p-3 text-sm">
              <p className="font-medium">{LABELS[m]}</p>
              <p className="text-slate-600">
                {c.found} found · <span className="text-brand-700">{c.new} new</span> · {c.duplicates} already there · <span className={c.errors ? "text-danger-700" : ""}>{c.errors} invalid</span> · {warningsOf(preview, m)} {warningsOf(preview, m) === 1 ? "warning" : "warnings"}
              </p>
            </div>
          );
        })}
      </div>

      {errors.length ? (
        <Alert tone="error" title={`${errors.length} ${errors.length === 1 ? "problem" : "problems"} found`}>
          <ul className="list-disc space-y-0.5 pl-5">
            {errors.map((i, n) => <li key={n}>{i.message}</li>)}
          </ul>
          <p className="mt-2">Fix the PDF and choose it again, or leave out the rows with problems below.</p>
        </Alert>
      ) : null}
      {warnings.length ? (
        <Alert tone="warning" title="Worth knowing">
          <ul className="list-disc space-y-0.5 pl-5">
            {warnings.map((i, n) => <li key={n}>{i.message}</li>)}
          </ul>
        </Alert>
      ) : null}
      {preview.nothingNew ? <Alert tone="info">Everything in this PDF is already in the mess. There is nothing new to import.</Alert> : null}

      <div className="space-y-2 text-sm">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={options.skipInvalid} disabled={busy} onChange={(e) => onOptions({ ...options, skipInvalid: e.target.checked })} />
          Leave out rows with problems (and their payments and attendance) and import the rest
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={options.includeFutureAttendance} disabled={busy} onChange={(e) => onOptions({ ...options, includeFutureAttendance: e.target.checked })} />
          Keep attendance dated after today (a future month is stored with its dates)
        </label>
      </div>

      <Tables preview={preview} />

      {error ? (
        <Alert tone="error" title="Nothing was imported">
          {describeError(error).message}
          {details.length ? <ul className="mt-1 list-disc pl-5">{details.slice(0, 8).map((d, n) => <li key={n}>{d.message}</li>)}</ul> : null}
        </Alert>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="primary" onClick={onConfirm} disabled={!preview.canImport || busy} loading={busy}>
          Confirm Import ({total} new records)
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

const th = "px-2 py-1.5 text-left font-medium text-slate-600";
const td = "px-2 py-1.5 align-top";
function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <details className="rounded-xl border border-line">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        {title} ({count})
      </summary>
      <div className="max-h-80 overflow-auto px-1 pb-2">
        <table className="w-full text-sm">{children}</table>
      </div>
    </details>
  );
}

function Tables({ preview: p }: { preview: DemoImportPreview }) {
  const head = (...cols: string[]) => (
    <thead>
      <tr>{cols.map((c) => <th key={c} className={th}>{c}</th>)}</tr>
    </thead>
  );
  const state = (s: DemoRecordState) => <td className={`${td} ${stateClass(s)}`}>{STATE_TEXT[s]}</td>;
  return (
    <div className="space-y-2">
      <Group title="Students" count={p.students.length}>
        {head("ID", "Name", "Joined", "Plan", "Fee status", "")}
        <tbody>{p.students.map((s) => <tr key={s.id}><td className={td}>{s.id}</td><td className={td}>{s.name}</td><td className={td}>{s.joinedOn}</td><td className={td}>{s.plan}</td><td className={td}>{s.paymentStatus}</td>{state(s.state)}</tr>)}</tbody>
      </Group>
      <Group title="Attendance (P present, A absent, L leave; day 1 to 30)" count={p.attendance.length}>
        {head("ID", "Name", "Days", "P", "A", "L", "")}
        <tbody>{p.attendance.map((a) => <tr key={a.studentId}><td className={td}>{a.studentId}</td><td className={td}>{a.name}</td><td className={`${td} font-mono text-xs tracking-wider`}>{a.days}</td><td className={td}>{a.present}</td><td className={td}>{a.absent}</td><td className={td}>{a.leave}</td>{state(a.state)}</tr>)}</tbody>
      </Group>
      <Group title="Fees and payments (simulated, recorded as cash)" count={p.payments.length}>
        {head("ID", "Name", "Fee charged", "Paid", "")}
        <tbody>{p.payments.map((x) => <tr key={x.studentId}><td className={td}>{x.studentId}</td><td className={td}>{x.name}</td><td className={td}>{formatPaise(x.chargePaise)}</td><td className={td}>{x.paidPaise ? formatPaise(x.paidPaise) : "Pending"}</td>{state(x.state)}</tr>)}</tbody>
      </Group>
      <Group title="Weekly menu" count={p.menus.length}>
        {head("Day", "Breakfast", "Lunch", "Dinner", "")}
        <tbody>{p.menus.map((m) => <tr key={m.day}><td className={td}>{m.day}</td><td className={td}>{m.breakfast}</td><td className={td}>{m.lunch}</td><td className={td}>{m.dinner}</td>{state(m.state)}</tr>)}</tbody>
      </Group>
      <Group title="Expenses (vendor is the description; paid in cash is assumed)" count={p.expenses.length}>
        {head("ID", "Description", "Category", "Amount", "Date", "")}
        <tbody>{p.expenses.map((x) => <tr key={x.id}><td className={td}>{x.id}</td><td className={td}>{x.description}</td><td className={td}>{x.category}</td><td className={td}>{formatPaise(x.amountPaise)}</td><td className={td}>{x.date}</td>{state(x.state)}</tr>)}</tbody>
      </Group>
      <Group title="Inventory (alerts are calculated from quantity, minimum and expiry)" count={p.inventory.length}>
        {head("ID", "Item", "Quantity", "Minimum", "Expires", "Alert", "")}
        <tbody>{p.inventory.map((i) => <tr key={i.id}><td className={td}>{i.id}</td><td className={td}>{i.item}</td><td className={td}>{i.quantity} {i.unit}</td><td className={td}>{i.minimum}</td><td className={td}>{i.expiresOn}</td><td className={td}>{ALERT_TEXT[i.alert]}</td>{state(i.state)}</tr>)}</tbody>
      </Group>
    </div>
  );
}

const LINKS: Record<DemoImportModule, string> = { students: "students", attendance: "attendance", payments: "billing", menus: "menus/templates", expenses: "expenses", inventory: "inventory" };
function Summary({ result, base, again }: { result: DemoImportResult; base: string; again: () => void }) {
  const total = DEMO_IMPORT_MODULES.reduce((n, m) => n + result.imported[m].created, 0);
  return (
    <section aria-label="Import summary" className={`${cardClass} space-y-4 p-4 sm:p-5`}>
      <h2 className="text-base font-semibold">3. Import finished</h2>
      <Alert tone="success" title={`${total} records were added to this mess`}>Nothing was sent to anyone.</Alert>
      <table className="w-full text-sm">
        <thead>
          <tr><th className={th}>Module</th><th className={th}>Added</th><th className={th}>Left alone</th><th className={th} /></tr>
        </thead>
        <tbody>
          {DEMO_IMPORT_MODULES.map((m) => (
            <tr key={m}>
              <td className={td}>{LABELS[m]}</td>
              <td className={td}>{result.imported[m].created}</td>
              <td className={td}>{result.imported[m].skipped}</td>
              <td className={td}>
                {m === "attendance" ? null : <Link className={linkClass} to={`${base}/${LINKS[m]}`}>Open</Link>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-slate-600">"Left alone" are records that were already there, or were left out. Importing the same PDF again adds nothing.</p>
      <Button onClick={again}>Import another PDF</Button>
    </section>
  );
}
