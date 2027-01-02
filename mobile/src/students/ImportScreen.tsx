import { useState } from "react";
import { Text, View } from "react-native";
import { PERMISSIONS, STUDENT_IMPORT, STUDENT_IMPORT_FIELDS, type StudentImportConfirmResponse, type StudentImportPreviewResponse, type StudentImportRow } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { FormSheet } from "../billing/form";
import { describeError } from "../lib/errors";
import { useMessMutation } from "../lib/useMessMutation";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, Field, MessChips, Pill, Sheet } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./manage.api";
import { pickStudentFile, type PickedFile } from "./pick-file";

const LABEL = Object.fromEntries(STUDENT_IMPORT_FIELDS.map((f) => [f.key, f.label])) as Record<string, string>;
const inputs = (list: StudentImportRow[]) => list.map(({ status: _s, flags: _f, matches: _m, ...r }) => r);

export default function ImportScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.STUDENTS_MANAGE) && active.messStatus === "ACTIVE";
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {allowed ? <Workflow key={active.messId} messId={active.messId} /> : <Body tone="muted">Students can be imported only into an active mess that you manage.</Body>}
    </Page>
  );
}

/**
 * Choose a file, see the students found, fix them, confirm, read the report. Nothing is saved before "Import".
 * Only name and mobile number are saved.
 */
function Workflow({ messId }: { messId: string }) {
  const [file, setFile] = useState<PickedFile | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<StudentImportPreviewResponse | null>(null);
  const [rows, setRows] = useState<StudentImportRow[]>([]);
  const [report, setReport] = useState<StudentImportConfirmResponse | null>(null);
  const [edited, setEdited] = useState(false);
  const [editing, setEditing] = useState<StudentImportRow | null>(null);
  const [column, setColumn] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [local, setLocal] = useState<string | null>(null);

  const read = useMessMutation(messId, (v: { file: PickedFile; mapping: Record<string, string> }) =>
    api.previewStudentFile(messId, { fileName: v.file.name, data: v.file.data, ...(Object.keys(v.mapping).length ? { mapping: v.mapping } : {}) }),
  );
  const check = useMessMutation(messId, (list: StudentImportRow[]) => api.checkStudentRows(messId, inputs(list)));
  const send = useMessMutation(messId, (list: StudentImportRow[]) => api.confirmStudentRows(messId, inputs(list)));

  function load(chosen: PickedFile, columns: Record<string, string>) {
    read.mutate(
      { file: chosen, mapping: columns },
      {
        onSuccess: (p) => {
          setPreview(p);
          setRows(p.rows);
          setEdited(false);
        },
      },
    );
  }

  async function choose() {
    setLocal(null);
    try {
      const chosen = await pickStudentFile(STUDENT_IMPORT.maxBytes);
      if (!chosen) return;
      setPreview(null);
      setRows([]);
      setReport(null);
      setMapping({});
      if (chosen.size > STUDENT_IMPORT.maxBytes) return setLocal("This file is larger than 6 MB. Split it into smaller files.");
      setFile(chosen);
      load(chosen, {});
    } catch {
      setLocal("Could not open the file. If this app was installed a while ago, install the latest version and try again.");
    }
  }

  const work = rows.filter((r) => r.status === "READY" || r.status === "NEEDS_FIX" || r.status === "NEEDS_REVIEW");
  const aside = rows.filter((r) => r.status === "DUPLICATE_IN_FILE" || r.status === "ALREADY_ENROLLED");
  const ready = rows.filter((r) => r.status === "READY");
  const error = read.error ?? check.error;

  if (report) {
    return (
      <>
        <Card title="Import results">
          <Body>{`${report.totals.enrolled} enrolled · ${report.totals.skipped} skipped · ${report.totals.failed} failed`}</Body>
          {report.notStored.length ? <Body tone="muted">{`Read but not saved: ${report.notStored.map((k) => LABEL[k]?.toLowerCase()).join(", ")}.`}</Body> : null}
          {report.results.map((r) => (
            <Text key={r.row} style={{ color: colors.charcoal }}>{`Row ${r.row} · ${r.name || "(no name)"} · ${r.message}`}</Text>
          ))}
        </Card>
        <Button label="Import another file" variant="secondary" onPress={() => (setReport(null), setPreview(null), setRows([]), setFile(null))} />
      </>
    );
  }

  return (
    <>
      <Card>
        <Body tone="muted">{`PDF, Excel (.xlsx), CSV or a photo of a list, up to 6 MB and ${STUDENT_IMPORT.maxRows} students. Each needs a name and a mobile number; only those two are saved. Nothing is imported until you confirm.`}</Body>
        <Button label="Choose a file" onPress={() => void choose()} busy={read.isPending} />
        {read.isPending ? <Body tone="muted">Reading the file. Scans and photos can take up to a minute.</Body> : null}
        {local ? <Body tone="error">{local}</Body> : null}
        {error ? <Body tone="error">{describeError(error).message}</Body> : null}
      </Card>
      {preview ? (
        <>
          <Card title={preview.fileName}>
            <Body>{`${ready.length} ready · ${work.length - ready.length} need fixing · ${aside.length} set aside`}</Body>
            {preview.notes.map((n) => (
              <Body key={n} tone="muted">{n}</Body>
            ))}
            {preview.columns?.map((c) => {
              const field = mapping[c.header] ?? c.field ?? "";
              return <Chip key={c.header} label={`${c.header} → ${field ? LABEL[field] : "Ignored"}`} on={Boolean(field)} accessibilityLabel={`Column ${c.header}`} onPress={() => setColumn(c.header)} />;
            })}
          </Card>
          {work.map((r) => (
            <Card key={r.row} label={`Row ${r.row}`}>
              <Text style={{ fontWeight: "700", color: colors.charcoal }}>{r.name || "(no name)"}</Text>
              <Text style={{ color: colors.muted }}>{`Row ${r.row} · ${r.phone || "no number"}`}</Text>
              <Pill text={r.status === "READY" ? "Ready" : r.status === "NEEDS_REVIEW" ? "Check against original" : "Needs fixing"} tone={r.status === "READY" ? "success" : "danger"} />
              {r.flags.map((f, i) => (
                <Body key={i} tone="muted">{`${LABEL[f.field]}: ${f.message}`}</Body>
              ))}
              <ChipRow>
                <Chip label="Edit" on={false} accessibilityLabel={`Edit row ${r.row}`} onPress={() => setEditing(r)} />
                <Chip label="Skip" on={false} accessibilityLabel={`Skip row ${r.row}`} onPress={() => (setEdited(true), setRows((all) => all.filter((x) => x.row !== r.row)))} />
              </ChipRow>
            </Card>
          ))}
          {aside.length ? (
            <Card title={`Set aside, not imported (${aside.length})`}>
              {aside.map((r) => (
                <Text key={r.row} style={{ color: colors.muted }}>{`Row ${r.row} · ${r.name || "(no name)"} · ${r.status === "ALREADY_ENROLLED" ? "Already a student" : "Duplicate in file"}`}</Text>
              ))}
            </Card>
          ) : null}
          {edited ? <Button label="Check again" variant="secondary" busy={check.isPending} onPress={() => check.mutate(rows, { onSuccess: (r) => (setRows(r.rows), setEdited(false)) })} /> : null}
          <Button label={`Import ${ready.length} student${ready.length === 1 ? "" : "s"}`} disabled={ready.length === 0 || edited} onPress={() => (send.reset(), setConfirming(true))} />
        </>
      ) : null}
      {editing ? (
        <RowSheet
          row={editing}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            setRows((all) => all.map((r) => (r.row === next.row ? next : r)));
            setEdited(true);
            setEditing(null);
          }}
        />
      ) : null}
      {column && file ? (
        <Sheet title={`What is "${column}"?`} onClose={() => setColumn(null)}>
          <ChipRow>
            {[{ key: "", label: "Ignore this column" }, ...STUDENT_IMPORT_FIELDS].map((f) => (
              <Chip
                key={f.key}
                label={f.label}
                on={false}
                onPress={() => {
                  const next = { ...mapping, [column]: f.key };
                  setMapping(next);
                  setColumn(null);
                  load(file, next);
                }}
              />
            ))}
          </ChipRow>
        </Sheet>
      ) : null}
      {confirming ? (
        <FormSheet title="Ready to import?" onClose={() => setConfirming(false)} pending={send.isPending} error={send.error} submit={`Yes, import ${ready.length}`} onSubmit={() => send.mutate(ready, { onSuccess: (r) => (setConfirming(false), setReport(r)) })}>
          <View style={{ gap: 4 }}>
            <Body>{`${ready.length} student${ready.length === 1 ? "" : "s"} will be added to this mess.`}</Body>
            <Body tone="muted">{`${work.length - ready.length} unfixed and ${aside.length} duplicate rows are left out. Nobody is overwritten.`}</Body>
          </View>
        </FormSheet>
      ) : null}
    </>
  );
}

function RowSheet({ row, onClose, onSave }: { row: StudentImportRow; onClose: () => void; onSave: (row: StudentImportRow) => void }) {
  const [name, setName] = useState(row.name);
  const [phone, setPhone] = useState(row.phone);
  return (
    <Sheet title={`Row ${row.row}`} onClose={onClose}>
      <Field label="Name" value={name} onChangeText={setName} autoCapitalize="words" />
      <Field label="Mobile number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      {row.ocr?.name ? <Body tone="muted">{`Scan read the name as “${row.ocr.name.text}”`}</Body> : null}
      {row.ocr?.phone ? <Body tone="muted">{`Scan read the number as “${row.ocr.phone.text}”`}</Body> : null}
      {/* Saving a scanned row also says it was compared with the original. */}
      <Button label={row.ocr ? "I checked this row" : "Save row"} onPress={() => onSave({ ...row, name, phone, ...(row.ocr ? { reviewed: true } : {}) })} />
    </Sheet>
  );
}
