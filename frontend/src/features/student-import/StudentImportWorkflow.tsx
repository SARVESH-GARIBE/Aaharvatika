import { STUDENT_IMPORT, STUDENT_IMPORT_FIELDS, type StudentImportConfirmResponse, type StudentImportFieldKey, type StudentImportFlag, type StudentImportPreviewResponse, type StudentImportRow } from "@aaharvatika/shared";
import { useId, useState, type ChangeEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { cardClass, inputClass, labelClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { checkStudentRows, confirmStudentRows, previewStudentFile } from "./student-import.api";

const ACCEPT = ".pdf,.xlsx,.xls,.csv,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,text/csv,image/jpeg,image/png,image/webp,image/heic,image/heif,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const FORMAT_LABEL = { pdf: "PDF", pdf_scanned: "Scanned PDF (read by OCR)", xlsx: "Excel workbook", csv: "CSV", jpeg: "JPEG image (read by OCR)", png: "PNG image (read by OCR)" } as const;
const LABEL = Object.fromEntries(STUDENT_IMPORT_FIELDS.map((f) => [f.key, f.label])) as Record<StudentImportFieldKey, string>;
const RING = { MISSING: "border-red-400 bg-red-50", INVALID: "border-red-400 bg-red-50", CHECK: "border-warning-400 bg-warning-50" } as const;
const OUTCOME = { ENROLLED: ["success", "Enrolled"], SKIPPED: ["warning", "Skipped"], FAILED: ["danger", "Failed"] } as const;

const FIELD_ORDER: StudentImportFieldKey[] = ["rollNumber", "name", "phone", "email", "guardianName", "guardianPhone", "joiningDate", "mealPlan", "monthlyFee", "room"];

/** The first thing wrong with a field, for its tooltip and the visible list. */
const flagOf = (row: StudentImportRow, field: StudentImportFieldKey): StudentImportFlag | undefined => row.flags.find((f) => f.field === field && f.level !== "CHECK") ?? row.flags.find((f) => f.field === field);

/**
 * One workflow for every format: choose a file, see the students found in an editable table (missing, invalid and
 * suspicious values marked), fix them, set duplicates aside, confirm, and read the report. Nothing is saved before
 * "Import". Only name and mobile number are saved; the rest is shown and the report says it was not stored.
 */
export function StudentImportWorkflow({ messId }: { messId: string }) {
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<StudentImportPreviewResponse | null>(null);
  const [rows, setRows] = useState<StudentImportRow[]>([]);
  const [report, setReport] = useState<StudentImportConfirmResponse | null>(null);
  const [busy, setBusy] = useState<null | "reading" | "checking" | "importing">(null);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const reset = () => (setPreview(null), setRows([]), setReport(null), setError(null), setLocal(null), setEdited(false), setMapping({}), setConfirming(false));

  async function read(chosen: File, columnMap?: Record<string, string>) {
    setError(null);
    setLocal(null);
    setBusy("reading");
    try {
      const result = await previewStudentFile(messId, chosen, columnMap);
      setPreview(result);
      setRows(result.rows);
      setEdited(false);
      setConfirming(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function take(chosen: File | null) {
    reset();
    setFile(chosen);
    if (!chosen) return;
    if (chosen.size > STUDENT_IMPORT.maxBytes) return setLocal("This file is larger than 6 MB. Split it into smaller files.");
    await read(chosen);
  }

  const choose = (e: ChangeEvent<HTMLInputElement>) => take(e.target.files?.[0] ?? null);

  /** The messwala says what a column means; the file is read again with that choice (edits made so far are replaced). */
  function remap(header: string, field: string) {
    const next = { ...mapping, [header]: field };
    setMapping(next);
    if (file) void read(file, next);
  }

  const edit = (row: number, field: StudentImportFieldKey, value: string) => {
    setEdited(true);
    setRows((all) => all.map((r) => (r.row === row ? { ...r, [field]: value } : r)));
  };
  const markReviewed = (row: number, reviewed: boolean) => {
    setEdited(true);
    setRows((all) => all.map((r) => (r.row === row ? { ...r, reviewed } : r)));
  };
  const remove = (row: number) => (setEdited(true), setRows((all) => all.filter((r) => r.row !== row)));
  const inputs = (list: StudentImportRow[]) => list.map(({ status: _s, flags: _f, matches: _m, ...r }) => r);

  async function recheck() {
    setBusy("checking");
    setError(null);
    try {
      setRows((await checkStudentRows(messId, inputs(rows))).rows);
      setEdited(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    setBusy("importing");
    setError(null);
    try {
      // Only rows that passed the checks are sent; the server checks them again.
      setReport(await confirmStudentRows(messId, inputs(rows.filter((r) => r.status === "READY"))));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  const work = rows.filter((r) => r.status === "READY" || r.status === "NEEDS_FIX" || r.status === "NEEDS_REVIEW");
  const aside = rows.filter((r) => r.status === "DUPLICATE_IN_FILE" || r.status === "ALREADY_ENROLLED");
  const ready = rows.filter((r) => r.status === "READY").length;
  const review = rows.filter((r) => r.status === "NEEDS_REVIEW").length;
  const failure = error ? describeError(error) : null;

  return (
    <section aria-label="Import students from a file" className={`${cardClass} space-y-4 p-5`}>
      <div>
        <h2 className="text-base font-semibold text-charcoal">Import students from a file</h2>
        <p className="mt-1 text-sm text-slate-600">
          PDF (typed or scanned), Excel (.xlsx), CSV, or a JPG, PNG, WebP or HEIC photo of a list. Each student needs a name and an Indian mobile number. Email, parent or guardian, joining date, meal plan, monthly fee and room are read and shown too, but are <strong>not saved yet</strong>. Nothing is imported until you confirm.
        </p>
      </div>
      <div>
        <label htmlFor={fileId} className={labelClass}>
          Student file
        </label>
        <div
          onDragOver={(e) => (e.preventDefault(), setDragging(true))}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (busy === null) void take(e.dataTransfer.files?.[0] ?? null);
          }}
          className={`rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${dragging ? "border-brand-600 bg-brand-50" : "border-line bg-cream"}`}
        >
          <p className="text-sm font-medium text-charcoal">Drag and drop a file here, or choose one</p>
          <p className="mt-0.5 text-xs text-slate-600">PDF, Excel (.xlsx), CSV or a photo · up to 6 MB · up to {STUDENT_IMPORT.maxRows} students</p>
          <input id={fileId} type="file" accept={ACCEPT} onChange={(e) => void choose(e)} disabled={busy !== null} className={`${inputClass} mx-auto mt-3 max-w-md py-2`} />
        </div>
      </div>
      {busy === "reading" ? (
        <p role="status" className="text-sm text-slate-600">
          Reading {file?.name}… scans and photos can take up to a minute.
        </p>
      ) : null}
      {local ? <Alert tone="error">{local}</Alert> : null}
      {failure ? (
        <Alert tone="error">
          {failure.message}
          {failure.requestId ? <span className="block text-xs opacity-80">Reference: {failure.requestId}</span> : null}
        </Alert>
      ) : null}

      {preview && !report ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            <strong>{preview.fileName}</strong> · {FORMAT_LABEL[preview.format]} · {rows.length} student{rows.length === 1 ? "" : "s"} found
          </p>
          {preview.notes.map((n) => (
            <Alert key={n} tone="warning">
              {n}
            </Alert>
          ))}
          {preview.columns?.length ? (
            <section aria-label="Columns in your file" className="rounded-xl border border-line p-3">
              <h3 className="text-sm font-semibold">Columns in your file</h3>
              <p className="text-xs text-slate-600">Matched automatically. If a column was matched wrongly or not at all, choose what it is.</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {preview.columns.map((c) => (
                  <label key={c.header} className="text-sm">
                    <span className="block truncate text-slate-700" title={c.header}>{c.header}</span>
                    <select
                      aria-label={`Column ${c.header}`}
                      value={mapping[c.header] ?? c.field ?? ""}
                      disabled={busy !== null}
                      onChange={(e) => remap(c.header, e.target.value)}
                      className={`${inputClass} py-1.5 ${c.field || mapping[c.header] ? "" : "border-warning-400 bg-warning-50"}`}
                    >
                      <option value="">Ignore this column</option>
                      {STUDENT_IMPORT_FIELDS.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </section>
          ) : null}
          <div className="flex flex-wrap gap-2 text-sm" aria-label="Summary">
            <Badge tone="success">{ready} ready</Badge>
            <Badge tone={work.length - ready - review ? "danger" : "neutral"}>{work.length - ready - review} need fixing</Badge>
            {review ? <Badge tone="warning">{review} to check against the original</Badge> : null}
            <Badge tone={aside.length ? "warning" : "neutral"}>{aside.length} set aside</Badge>
          </div>

          {work.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[64rem] text-left text-sm">
                <caption className="sr-only">Students found in the file. Edit any value, then check again.</caption>
                <thead>
                  <tr className="border-b border-line text-xs uppercase text-slate-500">
                    <th className="py-2 pr-2">Row</th>
                    {FIELD_ORDER.map((f) => (
                      <th key={f} className="px-1 py-2">
                        {LABEL[f]}
                        {STUDENT_IMPORT_FIELDS.find((x) => x.key === f)?.saved ? "" : " (not saved)"}
                      </th>
                    ))}
                    <th className="px-1 py-2">Status</th>
                    <th className="px-1 py-2">
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {work.map((r) => (
                    <tr key={r.row} className="border-b border-line align-top">
                      <td className="py-2 pr-2 text-slate-500">{r.row}</td>
                      {FIELD_ORDER.map((f) => {
                        const flag = flagOf(r, f);
                        return (
                          <td key={f} className="px-1 py-1.5">
                            <input
                              aria-label={`${LABEL[f]}, row ${r.row}`}
                              aria-invalid={flag && flag.level !== "CHECK" ? true : undefined}
                              title={flag?.message}
                              value={r[f]}
                              onChange={(e) => edit(r.row, f, e.target.value)}
                              className={`${inputClass} min-w-28 py-1.5 ${flag ? RING[flag.level] : ""}`}
                            />
                            {flag ? <p className={`mt-0.5 text-xs ${flag.level === "CHECK" ? "text-warning-800" : "text-red-700"}`}>{flag.message}</p> : null}
                            {r.ocr?.[f] && flag ? (
                              <p className="mt-0.5 text-xs text-slate-600">
                                Scan read: “{r.ocr[f]!.text}” ({Math.round(r.ocr[f]!.confidence)}% sure)
                              </p>
                            ) : null}
                          </td>
                        );
                      })}
                      <td className="px-1 py-2">
                        {r.status === "READY" ? <Badge tone="success">Ready</Badge> : r.status === "NEEDS_REVIEW" ? <Badge tone="warning">Check against original</Badge> : <Badge tone="danger">Needs fixing</Badge>}
                        {r.ocr && (r.status === "NEEDS_REVIEW" || r.reviewed) ? (
                          <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700">
                            <input type="checkbox" checked={r.reviewed === true} onChange={(e) => markReviewed(r.row, e.target.checked)} aria-label={`I checked row ${r.row}`} />I checked this row
                          </label>
                        ) : null}
                      </td>
                      <td className="px-1 py-1.5">
                        <Button variant="ghost" onClick={() => remove(r.row)} aria-label={`Remove row ${r.row}`}>
                          Skip
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Alert tone="warning">None of the students in this file can be imported as they are.</Alert>
          )}

          {aside.length ? (
            <section aria-label="Duplicates" className="rounded-xl border border-line p-3">
              <h3 className="text-sm font-semibold">Set aside, not imported ({aside.length})</h3>
              <ul className="mt-2 divide-y divide-line text-sm">
                {aside.map((r) => (
                  <li key={r.row} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                    <span className="w-14 text-slate-500">Row {r.row}</span>
                    <Badge tone="warning">{r.status === "ALREADY_ENROLLED" ? "Already a student" : "Duplicate in file"}</Badge>
                    <span>{r.name || "(no name)"}</span>
                    <span className="text-slate-600">{r.flags.find((f) => f.field === "phone")?.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void recheck()} disabled={busy !== null || !edited} loading={busy === "checking"}>
              Check again
            </Button>
            <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy !== null || ready === 0 || edited || confirming}>
              {`Review ${ready} student${ready === 1 ? "" : "s"} to import`}
            </Button>
            {edited ? <span className="text-sm text-slate-600">Check your changes before importing.</span> : null}
          </div>
          {confirming ? (
            <section aria-label="Confirm import" className="space-y-2 rounded-xl border-2 border-brand-600 bg-brand-50 p-4">
              <h3 className="text-base font-semibold text-charcoal">Ready to import?</h3>
              <ul className="list-disc pl-5 text-sm text-slate-800">
                <li><strong>{ready}</strong> student{ready === 1 ? "" : "s"} will be added to this mess.</li>
                <li>{work.length - ready} row{work.length - ready === 1 ? "" : "s"} that still need fixing or checking will be left out.</li>
                <li>{aside.length} duplicate or already-enrolled row{aside.length === 1 ? "" : "s"} will be left out; nobody is overwritten.</li>
                <li>No login or password is created for students. Only name and mobile number are saved.</li>
              </ul>
              <div className="flex flex-wrap gap-3">
                <Button variant="primary" onClick={() => void run()} loading={busy === "importing"} disabled={busy !== null}>
                  {`Yes, import ${ready} student${ready === 1 ? "" : "s"}`}
                </Button>
                <Button onClick={() => setConfirming(false)} disabled={busy !== null}>
                  Go back
                </Button>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {report ? (
        <section aria-label="Import results" className="space-y-3">
          <p className="text-sm">
            <span className="font-semibold text-success-700">{report.totals.enrolled} enrolled</span> · <span className="font-semibold">{report.totals.skipped} skipped</span> · <span className="font-semibold text-red-700">{report.totals.failed} failed</span>
          </p>
          {report.notStored.length ? <Alert tone="info">Read from the file but not saved (there is nowhere to keep them yet): {report.notStored.map((k) => LABEL[k].toLowerCase()).join(", ")}.</Alert> : null}
          <ul aria-label="Rows" className="max-h-[28rem] divide-y divide-line overflow-auto text-sm">
            {report.results.map((r) => (
              <li key={r.row} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="w-16 text-slate-600">Row {r.row}</span>
                <Badge tone={OUTCOME[r.outcome][0]}>{OUTCOME[r.outcome][1]}</Badge>
                <span>{r.name || "(no name)"}</span>
                <span className="text-slate-600">{r.message}</span>
              </li>
            ))}
          </ul>
          <Button
            onClick={() => {
              setFile(null);
              reset();
            }}
          >
            Import another file
          </Button>
        </section>
      ) : null}
    </section>
  );
}
