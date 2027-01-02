import { useState } from "react";
import { describeError } from "../lib/errors";
import { Body, Button, Chip, SectionTitle, Sheet } from "../ui/components";
import { ChipRow } from "../ui/layout";

export const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
export const rupees = (paise: number) => (paise / 100).toFixed(paise % 100 ? 2 : 0);

/** One of several, as chips under a label. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <>
      <SectionTitle>{label}</SectionTitle>
      <ChipRow>
        {options.map((o) => (
          <Chip key={o.value} label={o.label} on={o.value === value} onPress={() => onChange(o.value)} />
        ))}
      </ChipRow>
    </>
  );
}

/** A bottom sheet with its problem lines, one action and Cancel. It cannot be closed while saving. */
export function FormSheet({ title, onClose, pending, error, problem, submit, onSubmit, disabled, danger, children }: { title: string; onClose: () => void; pending: boolean; error?: unknown; problem?: string | null; submit: string; onSubmit: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <Sheet title={title} onClose={pending ? () => {} : onClose}>
      {children}
      {problem ? <Body tone="error">{problem}</Body> : null}
      {error ? <Body tone="error">{describeError(error).message}</Body> : null}
      <Button label={submit} variant={danger ? "danger" : "primary"} onPress={onSubmit} busy={pending} disabled={disabled} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={pending} />
    </Sheet>
  );
}

export const useProblem = () => useState<string | null>(null);
