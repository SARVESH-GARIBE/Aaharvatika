import { PERMISSIONS, type StudentDetailResponse } from "@aaharvatika/shared";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { EnrollStudentDialog } from "../../features/students/EnrollStudentDialog";
import { WhatsAppPanel } from "../../features/whatsapp/WhatsAppPanel";
import { ManualPassPanel } from "../../features/meals/ManualPassPanel";
import { HistoryTimeline } from "../../features/students/HistoryTimeline";
import { StudentStatusBadge, WhatsAppBadge } from "../../features/students/StatusBadge";
import { useStudent, useStudentActions } from "../../features/students/students.queries";
import { useStudentSetupActions } from "../../features/mess/mess.queries";
import { FormDialog, TextInput } from "../../features/billing/ui";
import { renameStudentRequestSchema } from "@aaharvatika/shared";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDate, formatDateTime, formatPhone } from "../../lib/format";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";

type Dialog = "deactivate" | "reactivate" | "wrong-number" | "replace" | "rename" | null;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr]">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-sm text-charcoal">{children}</dd>
    </div>
  );
}

export function StudentDetailPage() {
  const { membership } = useMess();
  const { messId, role } = membership;
  const { studentId = "" } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const student = useStudent(messId, studentId);
  const actions = useStudentActions(messId);
  const [dialog, setDialog] = useState<Dialog>(null);

  const canManage = can(role, PERMISSIONS.STUDENTS_MANAGE);
  const studentsPath = `/m/${encodeURIComponent(messId)}/students`;
  const detailPath = (id: string) => `${studentsPath}/${encodeURIComponent(id)}`;

  if (!can(role, PERMISSIONS.STUDENTS_VIEW)) return <Alert tone="info">Your role cannot see students.</Alert>;
  if (student.isPending) return <ListSkeleton label="Loading student…" rows={3} />;
  if (student.isError) {
    if (student.error instanceof ApiError && student.error.status === 404) return <NotFound message="This student does not exist in this mess." />;
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this student">
          {describeError(student.error).message}
        </Alert>
        <Button onClick={() => void student.refetch()}>Try again</Button>
      </div>
    );
  }

  const s: StudentDetailResponse = student.data;
  const close = () => {
    setDialog(null);
    // A reopened dialog must not show the previous attempt's error.
    actions.deactivate.reset();
    actions.reactivate.reset();
    actions.markWrongNumber.reset();
  };

  return (
    <div className="space-y-6">
      <Link to={studentsPath} className="text-sm font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline">
        ← All students
      </Link>

      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold sm:text-[1.65rem]">{s.name}</h1>
        <StudentStatusBadge status={s.status} />
      </header>

      {s.status === "WRONG_NUMBER" ? (
        <Alert tone="warning" title="This number was reported as wrong">
          <p>The record is kept, with its history, but it can no longer be used or reactivated.</p>
          {s.replacedByStudentId ? (
            <p className="mt-2">
              <Link to={detailPath(s.replacedByStudentId)} className="underline">
                View the student with the correct number
              </Link>
            </p>
          ) : canManage ? (
            <Button className="mt-3" variant="primary" onClick={() => setDialog("replace")}>
              Enroll the correct number
            </Button>
          ) : null}
        </Alert>
      ) : null}

      <section aria-labelledby="details-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
        <h2 id="details-heading" className="mb-1 text-base font-semibold">
          Details
        </h2>
        <dl className="divide-y divide-line">
          <Row label="Mobile number">{formatPhone(s.phone)}</Row>
          <Row label="Enrolled">{formatDate(s.enrolledAt)}</Row>
          <Row label="WhatsApp">
            <WhatsAppBadge confirmed={s.whatsappConfirmed} />
            <span className="ml-2 text-slate-600">
              {s.whatsappConfirmedAt ? `since ${formatDateTime(s.whatsappConfirmedAt)}` : "The student has not confirmed this number yet."}
            </span>
          </Row>
          {s.deactivatedAt && s.status !== "WRONG_NUMBER" ? <Row label="Deactivated">{formatDateTime(s.deactivatedAt)}</Row> : null}
          {can(role, PERMISSIONS.BILLING_VIEW) ? (
            <Row label="Billing">
              <Link to={`/m/${encodeURIComponent(messId)}/billing/accounts/${encodeURIComponent(s.id)}`} className="text-brand-700 underline">
                Account, balance and meal plan
              </Link>
            </Row>
          ) : null}
          {s.wrongNumberAt ? <Row label="Reported wrong">{formatDateTime(s.wrongNumberAt)}</Row> : null}
          {s.replacesStudentId ? (
            <Row label="Replaces">
              <Link to={detailPath(s.replacesStudentId)} className="text-brand-700 underline">
                The record with the wrong number
              </Link>
            </Row>
          ) : null}
        </dl>
      </section>

      {canManage && s.status !== "WRONG_NUMBER" ? (
        <section aria-labelledby="actions-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
          <h2 id="actions-heading" className="mb-3 text-base font-semibold">
            Actions
          </h2>
          <div className="flex flex-col gap-2 sm:flex-row">
            {s.status === "ACTIVE" ? (
              <Button onClick={() => setDialog("deactivate")}>Deactivate</Button>
            ) : (
              <Button variant="primary" onClick={() => setDialog("reactivate")}>
                Reactivate
              </Button>
            )}
            <Button onClick={() => setDialog("rename")}>Correct name</Button>
            <Button variant="danger" onClick={() => setDialog("wrong-number")}>
              Report wrong number
            </Button>
          </div>
        </section>
      ) : null}

      {canManage && s.status === "ACTIVE" ? <ManualPassPanel messId={messId} studentId={s.id} studentName={s.name} /> : null}

      <WhatsAppPanel messId={messId} studentId={s.id} studentName={s.name} canManage={canManage && s.status !== "WRONG_NUMBER"} />

      <section aria-labelledby="history-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
        <h2 id="history-heading" className="mb-3 text-base font-semibold">
          History
        </h2>
        <HistoryTimeline history={s.history} />
      </section>

      {dialog === "rename" ? (
        <RenameStudentDialog
          messId={messId}
          student={s}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast.show("success", "Name corrected.");
          }}
        />
      ) : null}
      {dialog === "deactivate" ? (
        <ConfirmDialog
          title={`Deactivate ${s.name}?`}
          confirmLabel="Deactivate"
          pending={actions.deactivate.isPending}
          error={actions.deactivate.error}
          onCancel={close}
          onConfirm={() =>
            actions.deactivate.mutate(s.id, {
              onSuccess: () => {
                close();
                toast.show("success", `${s.name} was deactivated.`);
              },
            })
          }
        >
          <p>They lose access straight away. Their record and history are kept, and you can reactivate them later.</p>
        </ConfirmDialog>
      ) : null}

      {dialog === "reactivate" ? (
        <ConfirmDialog
          title={`Reactivate ${s.name}?`}
          confirmLabel="Reactivate"
          pending={actions.reactivate.isPending}
          error={actions.reactivate.error}
          onCancel={close}
          onConfirm={() =>
            actions.reactivate.mutate(s.id, {
              onSuccess: () => {
                close();
                toast.show("success", `${s.name} was reactivated.`);
              },
            })
          }
        >
          <p>This is the same record, with the same history.</p>
          <p>The student has to confirm their number over WhatsApp again before they can use it.</p>
        </ConfirmDialog>
      ) : null}

      {dialog === "wrong-number" ? (
        <ConfirmDialog
          title="Report a wrong number?"
          confirmLabel="Report wrong number"
          tone="danger"
          pending={actions.markWrongNumber.isPending}
          error={actions.markWrongNumber.error}
          onCancel={close}
          onConfirm={() =>
            actions.markWrongNumber.mutate(s.id, {
              onSuccess: () => {
                toast.show("success", "Marked as a wrong number. Now enroll the correct one.");
                setDialog("replace");
              },
            })
          }
        >
          <p>
            Use this if <strong>{formatPhone(s.phone)}</strong> was typed wrongly or belongs to someone else.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>Access stops immediately.</li>
            <li>This record and its history stay as they are, and it can never be reactivated.</li>
            <li>The correct number is added as a new student. Nothing is copied across.</li>
            <li>This cannot be undone.</li>
          </ul>
        </ConfirmDialog>
      ) : null}

      {dialog === "replace" ? (
        <EnrollStudentDialog
          messId={messId}
          replaces={s}
          onClose={close}
          onEnrolled={(created) => {
            close();
            toast.show("success", `${created.name} was added with the correct number.`);
            void navigate(detailPath(created.id));
          }}
        />
      ) : null}
    </div>
  );
}

/** Corrects the name this mess uses for the student (audited). The phone number, the student's identity, never changes here. */
function RenameStudentDialog({ messId, student, onClose, onDone }: { messId: string; student: StudentDetailResponse; onClose: () => void; onDone: () => void }) {
  const { rename } = useStudentSetupActions(messId);
  const [name, setName] = useState(student.name);
  const [error, setError] = useState<string | null>(null);
  return (
    <FormDialog
      title={`Correct ${student.name}'s name`}
      onClose={onClose}
      pending={rename.isPending}
      error={rename.error}
      submitLabel="Save name"
      onSubmit={() => {
        const r = renameStudentRequestSchema.safeParse({ name });
        if (!r.success) return setError(r.error.issues[0]?.message ?? "Enter a name");
        setError(null);
        rename.mutate({ id: student.id, name: r.data.name }, { onSuccess: onDone });
      }}
    >
      <TextInput label="Name" value={name} onChange={setName} error={error} hint="How this mess knows the student; shown to the kitchen at scan. The old name stays in the history." />
    </FormDialog>
  );
}
