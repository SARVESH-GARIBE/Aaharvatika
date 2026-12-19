import { useId, useState, type ReactNode } from "react";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
}

interface Props {
  tabs: TabItem[];
  /** Accessible name for the tab list. */
  label: string;
  /** Controlled: the active tab id. Omit to let the component keep it. */
  value?: string;
  onChange?: (id: string) => void;
  defaultValue?: string;
}

/**
 * Tabs (ARIA tablist): ← → move between tabs and select them, Home/End jump. Only the active panel is
 * rendered, so a tab's queries run only once it is opened.
 */
export function Tabs({ tabs, label, value, onChange, defaultValue }: Props) {
  const base = useId();
  const [inner, setInner] = useState(defaultValue ?? tabs[0]?.id ?? "");
  const active = tabs.some((t) => t.id === (value ?? inner)) ? (value ?? inner) : (tabs[0]?.id ?? "");

  function select(id: string, focus = false) {
    setInner(id);
    onChange?.(id);
    if (focus) document.getElementById(`${base}-tab-${id}`)?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const at = tabs.findIndex((t) => t.id === active);
    const to = event.key === "ArrowRight" ? (at + 1) % tabs.length : event.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (to < 0) return;
    event.preventDefault();
    const next = tabs[to];
    if (next) select(next.id, true);
  }

  const current = tabs.find((t) => t.id === active);
  return (
    <div>
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <button
              key={t.id}
              id={`${base}-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={on ? 0 : -1}
              onClick={() => select(t.id)}
              className={`-mb-px min-h-10 whitespace-nowrap border-b-2 px-4 text-sm font-medium transition-colors duration-150 ${on ? "border-brand-600 text-brand-700" : "border-transparent text-slate-600 hover:text-charcoal"}`}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {current ? (
        <div id={`${base}-panel-${current.id}`} role="tabpanel" aria-labelledby={`${base}-tab-${current.id}`} tabIndex={0} className="pt-4 focus-visible:outline-none">
          {current.content}
        </div>
      ) : null}
    </div>
  );
}
