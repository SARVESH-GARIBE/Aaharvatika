import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { buttonClass } from "./styles";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Destructive actions are tinted red; confirm them with ConfirmDialog in onSelect. */
  danger?: boolean;
}

interface Props {
  /** Accessible name for the trigger, e.g. "Actions for Asha". */
  label: string;
  items: MenuItem[];
  /** The trigger's visible content (defaults to a "⋯" glyph). */
  children?: ReactNode;
  align?: "left" | "right";
}

/**
 * A contextual action menu (ARIA menu button): click or ↓ opens it, ↑ ↓ Home End move, Enter/Space chooses,
 * Escape closes and returns focus to the trigger. Only for actions that exist; never for navigation.
 */
export function Menu({ label, items, children, align = "right" }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const enabled = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];

  useEffect(() => {
    if (!open) return;
    enabled()[0]?.focus();
    function away(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  function closeToTrigger() {
    setOpen(false);
    trigger.current?.focus();
  }

  function onMenuKeyDown(event: React.KeyboardEvent) {
    const nodes = enabled();
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.stopPropagation(); // closes the menu, not a dialog around it
      closeToTrigger();
    } else if (event.key === "Tab") {
      setOpen(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      nodes[(at + 1) % nodes.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      nodes[(at - 1 + nodes.length) % nodes.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      nodes[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      nodes[nodes.length - 1]?.focus();
    }
  }

  return (
    <div ref={root} className="relative inline-block" data-popover-open={open ? "" : undefined}>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={children ? buttonClass("secondary", "sm") : buttonClass("ghost", "icon")}
      >
        {children ?? <span aria-hidden="true">⋯</span>}
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={`absolute z-30 mt-1.5 min-w-44 animate-fade-in rounded-xl border border-line bg-white p-1 shadow-raised ${align === "right" ? "right-0" : "left-0"}`}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={`flex w-full rounded-lg px-3 py-2 text-left text-sm transition-colors duration-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                item.danger ? "text-red-700 hover:bg-red-50 focus:bg-red-50" : "text-charcoal hover:bg-canvas focus:bg-canvas"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
