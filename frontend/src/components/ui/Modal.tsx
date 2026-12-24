import { useEffect, useId, useRef, type ReactNode } from "react";
import { CloseIcon } from "./icons";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: string;
  onClose: () => void;
  /** While true (a request is running) the dialog cannot be dismissed. */
  busy?: boolean;
  /** "drawer": a panel sliding in from the right edge (full height) for longer detail or edit flows. */
  variant?: "dialog" | "drawer";
  children: ReactNode;
}

/**
 * An accessible modal dialog: labelled, closes on Escape and backdrop click, keeps keyboard
 * focus inside while open and returns it to where it was afterwards.
 */
export function Modal({ title, onClose, busy = false, variant = "dialog", children }: ModalProps) {
  const drawer = variant === "drawer";
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  onCloseRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // Focus goes to the dialog's content, never to its close button.
    const first =
      panel.current?.querySelector<HTMLElement>("[data-autofocus], input, select, textarea") ??
      [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].find((el) => !el.hasAttribute("data-modal-close"));
    (first ?? panel.current)?.focus();
    const scrollBefore = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(event: KeyboardEvent) {
      // Escape inside an open date picker closes only the picker.
      if (event.key === "Escape" && (event.target as HTMLElement | null)?.closest?.("[data-popover-open]")) return;
      if (event.key === "Escape" && !busyRef.current) {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const firstItem = items[0] as HTMLElement;
      const lastItem = items[items.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = scrollBefore;
      previouslyFocused?.focus?.();
    };
  }, []);

  return (
    <div
      className={`fixed inset-0 z-40 flex animate-fade-in bg-charcoal/45 p-0 backdrop-blur-[2px] ${drawer ? "justify-end" : "items-end justify-center sm:items-center sm:p-4"}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={
          drawer
            ? "h-full w-full animate-dialog-in overflow-y-auto bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-dialog outline-none sm:max-w-md sm:rounded-l-2xl sm:p-6"
            : "max-h-[92dvh] w-full animate-dialog-in overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-dialog outline-none sm:max-w-lg sm:rounded-2xl sm:p-6"
        }
      >
        <div className="flex items-start gap-3">
          <h2 id={titleId} className="min-w-0 flex-1 pt-1 text-lg font-semibold leading-snug text-charcoal">
            {title}
          </h2>
          {/* Same as Escape or a click outside: the dialog's own onClose decides (it may ask about unsaved edits). */}
          <button
            type="button"
            data-modal-close
            aria-label="Close dialog"
            disabled={busy}
            onClick={onClose}
            className="-mr-2 -mt-1 grid size-9 shrink-0 place-items-center rounded-full text-slate-600 transition-colors duration-150 hover:bg-charcoal/5 hover:text-charcoal disabled:pointer-events-none disabled:opacity-40"
          >
            <CloseIcon className="size-5" />
          </button>
        </div>
        <div className="mt-3">{children}</div>
      </div>
    </div>
  );
}
