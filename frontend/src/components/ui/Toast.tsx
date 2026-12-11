import { AlertIcon, CheckIcon } from "./icons";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface ToastAction {
  label: string;
  onSelect: () => void;
}

interface Toast {
  id: number;
  /** "notice" is for something to look at that is not a failure (e.g. a notification). */
  tone: "success" | "error" | "notice";
  message: string;
  action?: ToastAction | undefined;
}

interface ToastApi {
  show: (tone: Toast["tone"], message: string, options?: { action?: ToastAction }) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const DISMISS_AFTER_MS = 6_000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((tone: Toast["tone"], message: string, options?: { action?: ToastAction }) => {
    setToasts((current) => [...current.slice(-2), { id: Date.now() + Math.random(), tone, message, action: options?.action }]);
  }, []);
  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDone={() => setToasts((current) => current.filter((t) => t.id !== toast.id))} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, DISMISS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [onDone]);
  return (
    <div
      role="status"
      className={`pointer-events-auto flex max-w-md animate-toast-in items-start gap-3 rounded-2xl bg-charcoal px-4 py-3 text-sm text-white shadow-raised`}
    >
      <span aria-hidden="true" className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${toast.tone === "success" ? "bg-success-600" : toast.tone === "notice" ? "bg-warning-500" : "bg-red-600"}`}>
        {toast.tone === "success" ? <CheckIcon className="size-3.5" /> : <AlertIcon className="size-3.5" />}
      </span>
      <span className="flex-1">{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          onClick={() => {
            toast.action?.onSelect();
            onDone();
          }}
          className="-my-0.5 shrink-0 rounded-full px-2.5 py-0.5 font-semibold text-brand-200 underline-offset-2 transition-colors hover:bg-white/10 hover:text-white"
        >
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" onClick={onDone} aria-label="Dismiss" className="-mr-1 grid size-6 place-items-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white">
        ×
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside <ToastProvider>");
  return context;
}
