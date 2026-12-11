import type { ButtonHTMLAttributes } from "react";
import { UndoIcon } from "./icons";
import { backLinkClass, buttonClass, type ButtonSize, type ButtonVariant } from "./styles";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows progress and blocks further clicks while a request is running. */
  loading?: boolean;
}

export function Button({ variant = "secondary", size = "md", loading = false, disabled, className = "", children, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={`${buttonClass(variant, size)} ${className}`} {...rest}>
      {loading ? <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
      {children}
    </button>
  );
}

/** Cancel in forms and dialogs: a compact terracotta icon that only closes or abandons, never navigates. */
export function CancelButton({ onClick, disabled, label = "Cancel" }: { onClick: () => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className={`${backLinkClass} size-9 disabled:pointer-events-none disabled:opacity-50`}>
      <UndoIcon className="size-[1.05rem]" />
    </button>
  );
}
