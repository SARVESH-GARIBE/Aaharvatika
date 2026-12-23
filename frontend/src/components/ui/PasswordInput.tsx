import { useState, type InputHTMLAttributes } from "react";
import { EyeIcon, EyeOffIcon } from "./icons";
import { inputClass } from "./styles";

/**
 * A password field with a Show/Hide toggle. Same look as every other input. The toggle is an eye icon, or with
 * `textToggle` the words Show / Hide (the sign-in pages).
 */
export function PasswordInput({ className = "", textToggle = false, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { textToggle?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input {...rest} type={shown ? "text" : "password"} className={`${inputClass} ${textToggle ? "pr-18" : "pr-11"} ${className}`} />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        title={shown ? "Hide password" : "Show password"}
        className={
          textToggle
            ? "absolute inset-y-1.5 right-1.5 rounded-xl px-3 text-[0.8125rem] font-semibold text-brand-700 hover:bg-brand-50"
            : "absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-lg text-slate-500 hover:text-charcoal"
        }
      >
        {textToggle ? (shown ? "Hide" : "Show") : shown ? <EyeOffIcon className="size-4.5" /> : <EyeIcon className="size-4.5" />}
      </button>
    </div>
  );
}
