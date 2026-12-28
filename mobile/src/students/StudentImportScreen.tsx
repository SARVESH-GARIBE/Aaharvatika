import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { STUDENT_IMPORT, STUDENT_IMPORT_FIELDS, type StudentImportConfirmResponse, type StudentImportRow, type StudentImportRowStatus } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { ImageSource, type PickedImage } from "../ocr/ImageSource";
import { Body, Button, Card, Chip, Field, Pill, Sheet, TONE } from "../ui/components";
import { colors, space } from "../ui/theme";
import { checkImport, confirmImport, previewImport, toInput } from "./import.api";

type Tone = keyof typeof TONE;
const STATUS: Record<StudentImportRowStatus, { label: string; tone: Tone }> = {
  READY: { label: "Ready", tone: "success" },
  NEEDS_FIX: { label: "Needs a fix", tone: "danger" },
  NEEDS_REVIEW: { label: "Check against the page", tone: "warning" },
  DUPLICATE_IN_FILE: { label: "Repeated on this page", tone: "neutral" },
  ALREADY_ENROLLED: { label: "Already a student", tone: "neutral" },
};
const FIELD_LABEL = Object.fromEntries(STUDENT_IMPORT_FIELDS.map((f) => [f.key, f.label]));

/** The other things read from the page, shown so they are seen, but never saved (the student record has nowhere for them). */
export function unsavedValues(row: StudentImportRow): string[] {
  return STUDENT_IMPORT_FIELDS.filter((f) => !f.saved && String(row[f.key] ?? "").trim() !== "").map((f) => `${f.label}: ${row[f.key]}`);
}

/**
 * Photograph a student register page; the server reads it into rows; the messwala corrects them and CONFIRMS before any student
 * is created. Only the name and mobile number are stored (the other things read are shown, and said not to be kept). A row
 * whose number is already a student, or repeats on the page, is never added again. The photo is not stored anywhere.
 */
export default function StudentImportScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const qc = useQueryClient();
  const [rows, setRows] = useState<StudentImportRow[] | null>(null);
  const [edited, setEdited] = useState<Set<number>>(new Set());
  const [notes, setNotes] = useState<string[]>([]);
  const [photo, setPhoto] = useState<PickedImage | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [report, setReport] = useState<StudentImportConfirmResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const preview = useMutation({ mutationFn: (image: PickedImage) => previewImport(active.messId, { fileName: "register.jpg", data: image.data }) });
  const check = useMutation({ mutationFn: (current: StudentImportRow[]) => checkImport(active.messId, { rows: current.map(toInput) }) });
  const confirm = useMutation({
    mutationFn: (current: StudentImportRow[]) => confirmImport(active.messId, { rows: current.map(toInput) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mess", active.messId] }),
  });

  const page = { style: { flex: 1, backgroundColor: colors.canvas }, contentContainerStyle: { padding: space.lg, gap: space.md, paddingBottom: space.xxl }, keyboardShouldPersistTaps: "handled" } as const;

  function send(image: PickedImage) {
    setPhoto(image);
    setProblem(null);
    preview.mutate(image, {
      onSuccess: (r) => {
        setRows(r.rows);
        setNotes(r.notes);
        setEdited(new Set());
      },
    });
  }
  const edit = (row: number, patch: Partial<StudentImportRow>) => {
    setRows((rs) => rs?.map((r) => (r.row === row ? { ...r, ...patch } : r)) ?? null);
    setEdited((e) => new Set(e).add(row));
  };
  const drop = (row: number) => setRows((rs) => rs?.filter((r) => r.row !== row) ?? null);

  /** Checks edited rows again (the server decides what is ready), then asks the person to confirm. */
  async function reviewAndConfirm() {
    if (!rows) return;
    setProblem(null);
    try {
      let current = rows;
      if (edited.size > 0) {
        const res = await check.mutateAsync(rows);
        current = res.rows;
        setRows(res.rows);
        setEdited(new Set());
      }
      if (current.some((r) => r.status === "READY")) setConfirming(true);
      else setProblem("No row is ready to add yet. Fix the rows marked in red or amber, or take the photo again.");
    } catch (err) {
      setProblem(describeError(err).message);
    }
  }

  if (report) {
    return (
      <ScrollView {...page}>
        <Card title="Done">
          <Body>{`${report.totals.enrolled} added, ${report.totals.skipped} skipped, ${report.totals.failed} failed.`}</Body>
          {report.results.map((r) => (
            <View key={r.row} style={{ gap: 2 }}>
              <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`${r.name || `Row ${r.row}`}: ${r.outcome === "ENROLLED" ? "added" : r.outcome === "SKIPPED" ? "skipped" : "not added"}`}</Text>
              {r.outcome !== "ENROLLED" ? <Text style={{ color: colors.muted }}>{r.message}</Text> : null}
            </View>
          ))}
          {report.notStored.length > 0 ? <Body tone="muted">{`Read from the page but not stored: ${report.notStored.map((k) => FIELD_LABEL[k]).join(", ")}.`}</Body> : null}
        </Card>
        <Button label="Back to students" onPress={() => router.replace("/students")} />
      </ScrollView>
    );
  }

  if (preview.isPending) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, backgroundColor: colors.canvas }}>
        <ActivityIndicator color={colors.brand600} size="large" />
        <Text style={{ color: colors.charcoal, fontWeight: "600" }}>Reading the page…</Text>
      </View>
    );
  }

  if (!rows) {
    return (
      <ScrollView {...page}>
        {preview.isError ? (
          <Card title="The page was not read">
            <Body tone="error">{describeError(preview.error).message}</Body>
            {photo ? <Button label="Send the same photo again" onPress={() => send(photo)} /> : null}
          </Card>
        ) : null}
        <ImageSource
          hint="Photograph one page of your student register, flat and in good light, with the names and mobile numbers in view. You will check every row before anyone is added."
          maxBytes={STUDENT_IMPORT.maxBytes}
          onPicked={send}
          onCancel={() => router.back()}
          cancelLabel="Cancel"
        />
      </ScrollView>
    );
  }

  const ready = rows.filter((r) => r.status === "READY").length;
  return (
    <ScrollView {...page}>
      <Card title="Check the students">
        <Body>{`${rows.length} row${rows.length === 1 ? "" : "s"} read from the page. Correct anything that is wrong. Nobody is added until you confirm.`}</Body>
        {notes.map((n) => (
          <Text key={n} style={{ color: colors.muted }}>{`• ${n}`}</Text>
        ))}
      </Card>
      {rows.length === 0 ? <Body>No students were found on this page. Take the photo again, closer and in better light.</Body> : null}
      {rows.map((r) => {
        const dirty = edited.has(r.row);
        return (
          <Card key={r.row} label={`Row ${r.row} ${r.name}`}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`Row ${r.row}`}</Text>
              {dirty ? <Pill text="Edited: not checked yet" tone="info" /> : <Pill text={STATUS[r.status].label} tone={STATUS[r.status].tone} />}
            </View>
            <Field label={`Name, row ${r.row}`} value={r.name} onChangeText={(v) => edit(r.row, { name: v })} maxLength={100} />
            <Field label={`Mobile number, row ${r.row}`} value={r.phone} onChangeText={(v) => edit(r.row, { phone: v })} keyboardType="phone-pad" maxLength={32} />
            {!dirty && r.flags.map((f) => (
              <Text key={`${f.field}-${f.message}`} style={{ color: f.level === "CHECK" ? colors.warning700 : colors.danger }}>{f.message}</Text>
            ))}
            {!dirty && r.matches ? <Text style={{ color: colors.muted }}>{r.matches}</Text> : null}
            {r.status === "NEEDS_REVIEW" && !dirty ? (
              <Chip label="I compared this row with the page and it is right" on={r.reviewed === true} accessibilityLabel={`Row ${r.row} is right`} onPress={() => edit(r.row, { reviewed: !(r.reviewed === true) })} />
            ) : null}
            {unsavedValues(r).length > 0 ? <Text style={{ color: colors.muted }}>{`Not stored: ${unsavedValues(r).join(" · ")}`}</Text> : null}
            <Button label={`Remove row ${r.row}`} variant="secondary" onPress={() => drop(r.row)} />
          </Card>
        );
      })}
      {problem ? <Body tone="error">{problem}</Body> : null}
      <Button label={edited.size > 0 ? "Check my changes and add" : `Add the ready students (${ready})`} onPress={() => void reviewAndConfirm()} busy={check.isPending} disabled={rows.length === 0} />
      <Button label="Take the photo again" variant="secondary" onPress={() => { setRows(null); setPhoto(null); preview.reset(); }} />
      <Button label="Cancel" variant="secondary" onPress={() => router.back()} />

      {confirming ? (
        <Sheet title="Add these students?" onClose={confirm.isPending ? () => undefined : () => setConfirming(false)}>
          <Body>{`${rows.filter((r) => r.status === "READY").length} student${rows.filter((r) => r.status === "READY").length === 1 ? "" : "s"} will be added to ${active.messName}. ${rows.filter((r) => r.status !== "READY").length} other row${rows.filter((r) => r.status !== "READY").length === 1 ? "" : "s"} will be skipped. Only the name and mobile number are saved.`}</Body>
          {rows.filter((r) => r.status === "READY").map((r) => (
            <Text key={r.row} style={{ color: colors.charcoal }}>{`${r.name} · ${r.phone}`}</Text>
          ))}
          {confirm.isError ? <Body tone="error">{describeError(confirm.error).message}</Body> : null}
          <Button
            label="Add students"
            busy={confirm.isPending}
            onPress={() =>
              confirm.mutate(rows, {
                onSuccess: (r) => {
                  setConfirming(false);
                  setReport(r);
                },
              })
            }
          />
          <Button label="Go back" variant="secondary" onPress={() => setConfirming(false)} disabled={confirm.isPending} />
        </Sheet>
      ) : null}
    </ScrollView>
  );
}
