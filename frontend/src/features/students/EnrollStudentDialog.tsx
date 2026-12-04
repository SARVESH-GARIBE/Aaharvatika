import { enrollStudentRequestSchema, type StudentDetailResponse, type StudentResponse } from "@aaharvatika/shared";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { mapEnrollError, type EnrollFailure } from "./enroll-errors";
import { useStudentActions } from "./students.queries";

interface Props {
  messId: string;
  /** Set when correcting a wrong number: the new student replaces this one. */
  replaces?: StudentResponse;
  onClose: () => void;
  onEnrolled: (student: StudentDetailResponse) => void;
}

const input = "mt-1 block min-h-10 w-full rounded-md border px-3 text-sm focus-visible:outline-2 focus-visible:outline-emerald-700";

export function EnrollStudentDialog({ messId, replaces, onClose, onEnrolled }: Props) {
  const { enroll } = useStudentActions(messId);
  const [name, setName] = useState(replaces?.name ?? "");
  const [phone, setPhone] = useState("");
  const [acknowledge, setAcknowledge] = useState(false);
  const [failure, setFailure] = useState<EnrollFailure | null>(null);
  const [fieldErrors, setFieldErrors] = useState<EnrollFailure["fieldErrors"]>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (enroll.isPending) return;
    setFailure(null);

    // The same rules the server applies, so mistakes are caught before a request is made.
    // The server still checks everything again.
    const parsed = enrollStudentRequestSchema.safeParse({
      name,
      phone,
      ...(replaces ? { replacesStudentId: replaces.id } : {}),
      ...(acknowledge ? { acknowledgePreviousWrongNumber: true } : {}),
    });
    if (!parsed.success) {
      const errors: EnrollFailure["fieldErrors"] = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === "name" || field === "phone") errors[field] ??= issue.message;
      }
      setFieldErrors(errors);
      // A problem with something that is not a visible field must not pass in silence.
      if (!errors.name && !errors.phone) setFailure({ fieldErrors: {}, message: "Please check the details and try again." });
      (errors.name ? nameRef : phoneRef).current?.focus();
      return;
    }
    setFieldErrors({});

    enroll.mutate(parsed.data, {
      onSuccess: onEnrolled,
      onError: (error) => {
        const mapped = mapEnrollError(error);
        setFailure(mapped);
        setFieldErrors(mapped.fieldErrors);
        if (mapped.fieldErrors.name) nameRef.current?.focus();
        else if (mapped.fieldErrors.phone) phoneRef.current?.focus();
      },
    });
  }

  const duplicateLink = failure?.existing ? `/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(failure.existing.studentId)}` : null;
  const askToAcknowledge = failure?.previouslyWrong && !replaces;

  return (
    <Modal title={replaces ? "Enroll the correct number" : "Add a student"} onClose={onClose} busy={enroll.isPending}>
      {replaces ? (
        <Alert tone="info" className="mb-4">
          This replaces the wrong number for <strong>{replaces.name}</strong>. The old record and its history stay as they are, and the new
          number starts fresh.
        </Alert>
      ) : null}

      <form onSubmit={submit} noValidate className="space-y-4">
        <div>
          <label htmlFor="student-name" className="text-sm font-medium text-slate-800">
            Name
          </label>
          <input
            ref={nameRef}
            id="student-name"
            value={name}
            maxLength={100}
            autoComplete="off"
            aria-invalid={fieldErrors.name ? true : undefined}
            aria-describedby={fieldErrors.name ? "student-name-error" : undefined}
            onChange={(event) => setName(event.target.value)}
            className={`${input} ${fieldErrors.name ? "border-red-600" : "border-slate-300"}`}
          />
          {fieldErrors.name ? (
            <p id="student-name-error" className="mt-1 text-sm text-red-700">
              {fieldErrors.name}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor="student-phone" className="text-sm font-medium text-slate-800">
            Mobile number
          </label>
          <input
            ref={phoneRef}
            id="student-phone"
            type="tel"
            inputMode="tel"
            value={phone}
            maxLength={32}
            autoComplete="off"
            placeholder="98765 43210"
            aria-invalid={fieldErrors.phone ? true : undefined}
            aria-describedby={fieldErrors.phone ? "student-phone-error" : "student-phone-hint"}
            onChange={(event) => setPhone(event.target.value)}
            className={`${input} ${fieldErrors.phone ? "border-red-600" : "border-slate-300"}`}
          />
          {fieldErrors.phone ? (
            <p id="student-phone-error" className="mt-1 text-sm text-red-700">
              {fieldErrors.phone}
            </p>
          ) : (
            <p id="student-phone-hint" className="mt-1 text-xs text-slate-500">
              10-digit Indian mobile number. Check it twice: this is how the student is identified.
            </p>
          )}
        </div>

        {failure?.existing && duplicateLink ? (
          <Alert tone="warning" title="This number is already enrolled">
            <Link to={duplicateLink} onClick={onClose} className="underline">
              {failure.existing.deactivated ? "Open the deactivated student to reactivate them" : "Open the existing student"}
            </Link>
          </Alert>
        ) : null}

        {failure?.previouslyWrong ? (
          <Alert tone="warning" title="This number was reported as wrong before">
            {replaces ? (
              <p>Use the student's correct number instead.</p>
            ) : (
              <>
                <p>If a different person really owns this number, you can add them. They get a new record and none of the earlier history.</p>
                <label className="mt-2 flex items-start gap-2">
                  <input type="checkbox" checked={acknowledge} onChange={(event) => setAcknowledge(event.target.checked)} className="mt-1" />
                  <span>This is a different person who owns this number</span>
                </label>
              </>
            )}
          </Alert>
        ) : null}

        {failure?.message ? (
          <Alert tone="error">
            {failure.message}
            {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
          </Alert>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button onClick={onClose} disabled={enroll.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={enroll.isPending} disabled={askToAcknowledge === true && !acknowledge}>
            {replaces ? "Enroll correct number" : "Add student"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
