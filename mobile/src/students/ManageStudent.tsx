import { useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { enrollStudentRequestSchema, type StudentDetailResponse } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { FormSheet, useProblem } from "../billing/form";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useMessMutation } from "../lib/useMessMutation";
import { Body, Button, Card, Field, Pill } from "../ui/components";
import { ChipRow } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./manage.api";

/** Add one student by name and mobile number. `replaces` enrolls the right number for a wrong-number record. */
export function AddStudentSheet({ messId, replaces, onClose }: { messId: string; replaces?: StudentDetailResponse; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(replaces?.name ?? "");
  const [phone, setPhone] = useState("");
  const [problem, setProblem] = useProblem();
  const add = useMessMutation(messId, (body: Parameters<typeof api.enrollStudent>[1]) => api.enrollStudent(messId, body));
  const code = add.error instanceof ApiError ? add.error.code : null;
  const previouslyWrong = code === "PHONE_PREVIOUSLY_WRONG";

  function submit() {
    const r = enrollStudentRequestSchema.safeParse({
      name,
      phone,
      ...(replaces ? { replacesStudentId: replaces.id } : {}),
      ...(previouslyWrong ? { acknowledgePreviousWrongNumber: true } : {}),
    });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the details");
    setProblem(null);
    add.mutate(r.data, {
      onSuccess: (student) => {
        onClose();
        router.push({ pathname: "/students/[studentId]", params: { studentId: student.id, messId } });
      },
    });
  }

  return (
    <FormSheet
      title={replaces ? "Enroll the correct number" : "Add student"}
      onClose={onClose}
      pending={add.isPending}
      error={previouslyWrong ? undefined : add.error}
      problem={problem ?? (previouslyWrong ? "This number was marked wrong here before. Add again to start a new, empty record." : null)}
      submit={previouslyWrong ? "Add anyway" : "Add student"}
      onSubmit={submit}
    >
      <Field label="Name" value={name} onChangeText={setName} autoCapitalize="words" />
      <Field label="Mobile number" hint="10 digits" value={phone} onChangeText={setPhone} keyboardType="number-pad" />
    </FormSheet>
  );
}

type Dialog = "rename" | "deactivate" | "reactivate" | "wrong-number" | "replace" | null;

const CONFIRM = {
  deactivate: { title: "Deactivate this student?", submit: "Deactivate", text: "They stop getting meals. Their history and balance are kept, and they can be reactivated." },
  reactivate: { title: "Reactivate this student?", submit: "Reactivate", text: "They can eat at your mess again." },
  "wrong-number": { title: "Report a wrong number?", submit: "Report wrong number", text: "This record is closed for good. You can then enroll the correct number. History stays with this record." },
} as const;

export function StudentActions({ messId, student }: { messId: string; student: StudentDetailResponse }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const wrong = student.status === "WRONG_NUMBER";
  return (
    <>
      <ChipRow>
        {wrong ? (
          student.replacedByStudentId ? null : <Button label="Enroll the correct number" onPress={() => setDialog("replace")} />
        ) : (
          <>
            <Button label="Correct name" variant="secondary" onPress={() => setDialog("rename")} />
            {student.status === "ACTIVE" ? (
              <Button label="Deactivate" variant="secondary" onPress={() => setDialog("deactivate")} />
            ) : (
              <Button label="Reactivate" onPress={() => setDialog("reactivate")} />
            )}
            <Button label="Report wrong number" variant="danger" onPress={() => setDialog("wrong-number")} />
          </>
        )}
      </ChipRow>
      {dialog === "rename" ? <RenameSheet messId={messId} student={student} onClose={() => setDialog(null)} /> : null}
      {dialog === "replace" ? <AddStudentSheet messId={messId} replaces={student} onClose={() => setDialog(null)} /> : null}
      {dialog === "deactivate" || dialog === "reactivate" || dialog === "wrong-number" ? <ConfirmAction messId={messId} studentId={student.id} action={dialog} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

function ConfirmAction({ messId, studentId, action, onClose }: { messId: string; studentId: string; action: api.StudentAction; onClose: () => void }) {
  const run = useMessMutation(messId, () => api.studentAction(messId, studentId, action));
  const c = CONFIRM[action];
  return (
    <FormSheet title={c.title} onClose={onClose} pending={run.isPending} error={run.error} submit={c.submit} danger={action !== "reactivate"} onSubmit={() => run.mutate(undefined, { onSuccess: onClose })}>
      <Body>{c.text}</Body>
    </FormSheet>
  );
}

function RenameSheet({ messId, student, onClose }: { messId: string; student: StudentDetailResponse; onClose: () => void }) {
  const [name, setName] = useState(student.name);
  const [problem, setProblem] = useProblem();
  const rename = useMessMutation(messId, (v: string) => api.renameStudent(messId, student.id, v));
  function submit() {
    const r = enrollStudentRequestSchema.shape.name.safeParse(name);
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Enter a name");
    setProblem(null);
    rename.mutate(r.data, { onSuccess: onClose });
  }
  return (
    <FormSheet title="Correct name" onClose={onClose} pending={rename.isPending} error={rename.error} problem={problem} submit="Save name" onSubmit={submit}>
      <Field label="Name" value={name} onChangeText={setName} autoCapitalize="words" />
    </FormSheet>
  );
}

const STATE = {
  NOT_INVITED: { label: "Not messaged yet", tone: "neutral", text: "Replies start as soon as the student sends any message to the mess from their enrolled number." },
  INVITED: { label: "Code given", tone: "neutral", text: "Waiting for the student to send the code from their enrolled number." },
  CONFIRMED: { label: "On WhatsApp", tone: "success", text: "The student has messaged the mess from this number." },
  OPTED_OUT: { label: "Opted out", tone: "neutral", text: "The student asked not to get WhatsApp messages." },
  INACTIVE: { label: "Unavailable", tone: "neutral", text: "Deactivated students and wrong numbers cannot use WhatsApp." },
} as const;

/** WhatsApp state, a restart code after STOP, and a recorded opt-out. */
export function StudentWhatsApp({ messId, studentId, studentName, canManage }: { messId: string; studentId: string; studentName: string; canManage: boolean }) {
  const q = useQuery({ queryKey: ["mess", messId, "students", "whatsapp", studentId], queryFn: ({ signal }) => api.getStudentWhatsApp(messId, studentId, signal) });
  const invite = useMessMutation(messId, () => api.createWhatsAppInvite(messId, studentId));
  const revoke = useMessMutation(messId, () => api.revokeWhatsAppInvite(messId, studentId));
  const optOut = useMessMutation(messId, () => api.recordWhatsAppOptOut(messId, studentId));
  const [confirming, setConfirming] = useState(false);
  const code = invite.data;
  const data = q.data;
  const error = invite.error ?? revoke.error;

  return (
    <Card title="WhatsApp">
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {data ? (
        <>
          <Pill text={STATE[data.state].label} tone={STATE[data.state].tone} />
          <Body tone="muted">{STATE[data.state].text}</Body>
          {!data.deliveryEnabled ? <Body tone="muted">WhatsApp is not connected yet: messages are queued.</Body> : null}
          {code ? (
            <>
              <Body>{`Give this code to ${studentName} in person. It is shown only once.`}</Body>
              <Text selectable accessibilityLabel="Restart code" style={{ fontSize: 28, fontWeight: "700", color: colors.charcoal }}>{code.code}</Text>
              <Body tone="muted">{`From their enrolled number, they send “${code.instruction}” to ${code.whatsappNumber ?? "the mess WhatsApp number"}. It works until ${formatDay(code.expiresAt)}.`}</Body>
            </>
          ) : null}
          {canManage && data.state !== "INACTIVE" ? (
            <ChipRow>
              {data.state === "OPTED_OUT" ? <Button label="Create a restart code" variant="secondary" busy={invite.isPending} onPress={() => invite.mutate(undefined)} /> : null}
              {data.invite && !code ? <Button label="Cancel the code" variant="secondary" busy={revoke.isPending} onPress={() => revoke.mutate(undefined)} /> : null}
              {data.state === "CONFIRMED" ? <Button label="Record opt-out" variant="secondary" onPress={() => setConfirming(true)} /> : null}
            </ChipRow>
          ) : null}
          {error ? <Body tone="error">{describeError(error).message}</Body> : null}
          {data.consents.map((c, i) => (
            <Text key={`${c.at}-${i}`} style={{ fontSize: 13, color: colors.muted }}>{`${c.kind === "OPT_IN" ? "Started" : "Stopped"}, ${formatDay(c.at)}`}</Text>
          ))}
        </>
      ) : null}
      {confirming ? (
        <FormSheet title="Record WhatsApp opt-out?" onClose={() => setConfirming(false)} pending={optOut.isPending} error={optOut.error} submit="Record opt-out" danger onSubmit={() => optOut.mutate(undefined, { onSuccess: () => setConfirming(false) })}>
          <Body>Only do this when the student asked you to stop. Meals are not affected. To start again they need a new code.</Body>
        </FormSheet>
      ) : null}
    </Card>
  );
}
