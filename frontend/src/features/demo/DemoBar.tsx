import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { demoHome, demoRole, startDemo, stopDemo } from "./demo-mode";

const item = "block w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-charcoal hover:bg-charcoal/5";

/** The persistent DEMO MODE indicator, shown on every screen while the demo is on, with its controls. */
export function DemoBar() {
  useLocation(); // re-read the mode on every navigation
  const role = demoRole();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");

  // Room at the bottom of the page, so the indicator never hides the last row. Full-height layouts subtract the same
  // --demo-space from their height, so this room never by itself makes a page scroll.
  useEffect(() => {
    const body = document.body;
    if (role) body.style.setProperty("--demo-space", "3.5rem");
    body.style.paddingBottom = role ? "var(--demo-space)" : "";
    return () => {
      body.style.removeProperty("--demo-space");
      body.style.paddingBottom = "";
    };
  }, [role]);

  if (!role) return null;
  const other = role === "MESSWALA" ? "KITCHEN_STAFF" : "MESSWALA";

  return (
    <aside aria-label="Demo mode" className="fixed bottom-3 left-1/2 z-[25] flex -translate-x-1/2 flex-col items-center gap-2">
      {open ? (
        <div className="w-60 rounded-xl border border-line bg-white p-1.5 shadow-raised">
          <p className="px-3 py-1.5 text-xs text-slate-600">Fictional data, stored only in this tab. No real messages or payments.</p>
          <button type="button" className={item} onClick={() => (setOpen(false), startDemo(other), client.clear(), void navigate(demoHome(other)))}>
            Switch to {other === "MESSWALA" ? "Messwala" : "Kitchen staff"}
          </button>
          <Link to="/demo/student" className={item} onClick={() => setOpen(false)}>
            Student WhatsApp preview
          </Link>
          <button
            type="button"
            className={item}
            onClick={() => void import("./demo-server").then(({ resetDemo }) => (resetDemo(), setNote("Demo data reset"), setOpen(false), client.resetQueries()))}
          >
            Reset demo
          </button>
          <button type="button" className={item} onClick={() => (setOpen(false), stopDemo(), client.clear(), void navigate("/login"))}>
            Exit demo
          </button>
        </div>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => (setNote(""), setOpen(!open))}
        className="rounded-full border-2 border-white bg-warning-700 px-4 py-2 text-xs font-bold tracking-wide whitespace-nowrap text-white shadow-raised"
      >
        DEMO MODE · {note || (role === "MESSWALA" ? "Messwala" : "Kitchen")} {open ? "▾" : "▴"}
      </button>
    </aside>
  );
}
