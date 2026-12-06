import { useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { versionChoices } from "./day-state";
import { inputClass } from "../../components/ui/styles";

interface Props {
  mealName: string;
  current: { version: number; state: "PUBLISHED" | "WITHDRAWN" };
  /** The meal already has an override, which the copy will replace. */
  replacesOverride: boolean;
  pending: boolean;
  error: { message: string; requestId?: string } | null;
  onCopy: (version: number) => void;
  onClose: () => void;
}

/**
 * Copies a published version of this meal into this day's override, to publish it again later as a NEW
 * version. The published version itself is only read.
 */
export function CopyVersionDialog({ mealName, current, replacesOverride, pending, error, onCopy, onClose }: Props) {
  const choices = versionChoices(current.version);
  // A withdrawn latest version has nothing to copy: start from the one before it.
  const [version, setVersion] = useState(current.state === "WITHDRAWN" && current.version > 1 ? current.version - 1 : current.version);

  function submit(event: FormEvent) {
    event.preventDefault();
    onCopy(version);
  }

  return (
    <Modal title={`Use a published ${mealName} menu`} onClose={onClose} busy={pending}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-700">Its items and note become this day's menu for {mealName}. You can still change them before publishing.</p>
        <div>
          <label htmlFor="copy-version" className="text-sm font-medium text-slate-800">
            Version
          </label>
          <select
            id="copy-version"
            value={version}
            disabled={pending}
            onChange={(event) => setVersion(Number(event.target.value))}
            className={`mt-1.5 ${inputClass}`}
          >
            {choices.map((v) => (
              <option key={v} value={v}>
                Version {v}
                {v === current.version ? (current.state === "WITHDRAWN" ? " (latest, withdrawn)" : " (latest)") : ""}
              </option>
            ))}
          </select>
        </div>
        {replacesOverride ? <Alert tone="warning">This replaces the change already made for this day.</Alert> : null}
        {error ? (
          <Alert tone="error" title="Not copied">
            <p>{error.message}</p>
            {error.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {error.requestId}</span> : null}
          </Alert>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={pending}>
            Use this version
          </Button>
        </div>
      </form>
    </Modal>
  );
}
