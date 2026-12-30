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
import { isDemo } from "../../features/demo/demo-mode";
import { StudentDeliveryAddress } from "../../features/delivery/StudentDeliveryAddress";
import { ServiceModePanel } from "../../features/students/ServiceModePanel";
import { WhatsAppPanel } from "../../features/whatsapp/WhatsAppPanel";
import { HistoryTimeline } from "../../features/students/HistoryTimeline";
import { StudentStatusBadge, WhatsAppBadge } from "../../features/students/StatusBadge";
import { useStudent, useStudentActions } from "../../features/students/students.queries";
import { useStudentSetupActions } from "../../features/mess/mess.queries";
import { FormDialog, TextInput } from "../../features/billing/ui";
import { renameStudentRequestSchema } from "@aaharvatika/shared";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDate, formatPhone } from "../../lib/format";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";
import { backLinkClass, buttonClass, cardClass } from "../../components/ui/styles";
import { ArrowLeftIcon } from "../../components/ui/icons";

type Dialog = "deactivate" | "reactivate" | "wrong-number" | "replace" | "rename" | null;

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-1">
      <dt>{label}:</dt>
      <dd className="text-charcoal">{children}</dd>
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
  const canBilling = can(role, PERMISSIONS.BILLING_VIEW);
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
    <div className="space-y-4">
      <Link to={studentsPath} className={backLinkClass} aria-label="Back to All students" title="Back to All students">
        <ArrowLeftIcon className="size-4" />
      </Link>

      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold sm:text-2xl">{s.name}</h1>
          <StudentStatusBadge status={s.status} />
          <WhatsAppBadge confirmed={s.whatsappConfirmed} />
        </div>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
          <Meta label="Mobile number">{formatPhone(s.phone)}</Meta>
          <Meta label="Enrolled">{formatDate(s.enrolledAt)}</Meta>
          {s.deactivatedAt && s.status !== "WRONG_NUMBER" ? <Meta label="Deactivated">{formatDate(s.deactivatedAt)}</Meta> : null}
          {s.wrongNumberAt ? <Meta label="Reported wrong">{formatDate(s.wrongNumberAt)}</Meta> : null}
          {s.replacesStudentId ? (
            <Meta label="Replaces">
              <Link to={detailPath(s.replacesStudentId)} className="text-brand-700 underline">
                The record with the wrong number
              </Link>
            </Meta>
          ) : null}
        </dl>
      </header>

      {s.status === "WRONG_NUMBER" ? (
        <Alert tone="warning" title="This number was reported as wrong">
          <p>The record is kept but cannot be reactivated.</p>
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

      {(canManage && s.status !== "WRONG_NUMBER") || canBilling ? (
        <div role="group" aria-label="Actions" className="flex flex-wrap gap-2">
          {canBilling ? (
            <Link to={`/m/${encodeURIComponent(messId)}/billing/accounts/${encodeURIComponent(s.id)}`} className={buttonClass("primary", "sm")}>
              View Billing
            </Link>
          ) : null}
          {!canManage || s.status === "WRONG_NUMBER" ? null : s.status === "ACTIVE" ? (
            <Button size="sm" onClick={() => setDialog("deactivate")}>Deactivate</Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => setDialog("reactivate")}>
              Reactivate
            </Button>
          )}
          {canManage && s.status !== "WRONG_NUMBER" ? (
            <>
              <Button size="sm" onClick={() => setDialog("rename")}>Correct name</Button>
              <Button size="sm" variant="danger" onClick={() => setDialog("wrong-number")}>
                Report wrong number
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {canManage && s.status === "ACTIVE" && !isDemo() ? <StudentDeliveryAddress messId={messId} studentId={s.id} studentName={s.name} phone={s.phone} /> : null}

      {s.status === "ACTIVE" ? (
        <ServiceModePanel mode={s.serviceMode} whatsappConfirmed={s.whatsappConfirmed} canManage={canManage && !isDemo()} pending={actions.setServiceMode.isPending} error={actions.setServiceMode.error} onChoose={(mode) => actions.setServiceMode.mutate({ id: s.id, mode })} />
      ) : null}

      <WhatsAppPanel messId={messId} studentId={s.id} studentName={s.name} canManage={canManage && s.status !== "WRONG_NUMBER"} />

      <section aria-labelledby="history-heading" className={`${cardClass} p-4`}>
        <h2 id="history-heading" className="mb-2 text-sm font-semibold">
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
      <TextInput label="Name" value={name} onChange={setName} error={error} hint="Shown to the kitchen at scan." />
    </FormDialog>
  );
}
