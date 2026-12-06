import { createTemplateRequestSchema, MENU_LIMITS, type TemplateResponse, type TemplateSummaryResponse } from "@aaharvatika/shared";
import { useRef, useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { describeTemplateError, isNameTaken } from "./template-errors";
import { useTemplateActions } from "./templates.queries";
import { controlBase } from "../../components/ui/styles";

interface Props {
  messId: string;
  /** Templates that can be copied (active and archived). */
  templates: TemplateSummaryResponse[];
  /** Pre-selects a template to copy ("Make a copy"). */
  copyFrom?: TemplateSummaryResponse;
  onClose: () => void;
  onCreated: (template: TemplateResponse) => void;
}

const field = `mt-1.5 ${controlBase}`;

export function CreateTemplateDialog({ messId, templates, copyFrom, onClose, onCreated }: Props) {
  const { create } = useTemplateActions(messId);
  const [name, setName] = useState(copyFrom ? `Copy of ${copyFrom.name}`.slice(0, MENU_LIMITS.templateName) : "");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState(copyFrom?.id ?? "");
  const [errors, setErrors] = useState<{ name?: string; description?: string }>({});
  const [failure, setFailure] = useState<{ message: string; requestId?: string } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    setFailure(null);
    // The same rules the server applies; the server checks everything again.
    const parsed = createTemplateRequestSchema.safeParse({ name, description, ...(source ? { copyFromTemplateId: source } : {}) });
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "name") next.name ??= issue.message;
        if (issue.path[0] === "description") next.description ??= issue.message;
      }
      setErrors(next);
      if (!next.name && !next.description) setFailure({ message: "Please check the details and try again." });
      if (next.name) nameRef.current?.focus();
      return;
    }
    setErrors({});
    const body = {
      name: parsed.data.name,
      description: parsed.data.description,
      ...(parsed.data.copyFromTemplateId ? { copyFromTemplateId: parsed.data.copyFromTemplateId } : {}),
    };
    create.mutate(body, {
      onSuccess: onCreated,
      onError: (error) => {
        if (isNameTaken(error)) {
          setErrors({ name: describeTemplateError(error).message });
          nameRef.current?.focus();
        } else {
          setFailure(describeTemplateError(error));
        }
      },
    });
  }

  return (
    <Modal title={copyFrom ? "Copy template" : "New template"} onClose={onClose} busy={create.isPending}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <div>
          <label htmlFor="template-name" className="text-sm font-medium text-slate-800">
            Name
          </label>
          <input
            ref={nameRef}
            id="template-name"
            value={name}
            maxLength={MENU_LIMITS.templateName + 20}
            autoComplete="off"
            placeholder="Standard week"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? "template-name-error" : undefined}
            onChange={(event) => setName(event.target.value)}
            className={`${field} ${errors.name ? "border-red-600" : "border-line-strong"}`}
          />
          {errors.name ? (
            <p id="template-name-error" className="mt-1 text-sm text-red-700">
              {errors.name}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor="template-description" className="text-sm font-medium text-slate-800">
            Description <span className="font-normal text-slate-600">(optional)</span>
          </label>
          <input
            id="template-description"
            value={description}
            maxLength={MENU_LIMITS.templateDescription + 20}
            autoComplete="off"
            placeholder="Term time"
            aria-invalid={errors.description ? true : undefined}
            aria-describedby={errors.description ? "template-description-error" : undefined}
            onChange={(event) => setDescription(event.target.value)}
            className={`${field} ${errors.description ? "border-red-600" : "border-line-strong"}`}
          />
          {errors.description ? (
            <p id="template-description-error" className="mt-1 text-sm text-red-700">
              {errors.description}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor="template-source" className="text-sm font-medium text-slate-800">
            Start from
          </label>
          <select id="template-source" value={source} onChange={(event) => setSource(event.target.value)} className={`${field} border-line-strong bg-white`}>
            <option value="">An empty week</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                A copy of {t.name}
                {t.archived ? " (archived)" : ""}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-600">A copy takes the whole weekly plan. The two templates are independent afterwards.</p>
        </div>

        {failure ? (
          <Alert tone="error">
            {failure.message}
            {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
          </Alert>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            Create template
          </Button>
        </div>
      </form>
    </Modal>
  );
}
