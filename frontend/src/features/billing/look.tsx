import { useContext, useId, useState, type ComponentType, type ReactNode, type SVGProps } from "react";
import { Link } from "react-router";
import { MessContext } from "../../routes/mess-context";
import { avatarTone, initials } from "../students/StudentList";
import { FormDialog, Select } from "./ui";

/**
 * The billing screens' shared look, matching Today, Students and Menus: the mess-name eyebrow over a serif title,
 * count tiles that double as filters (green when picked), pill switches, a pill search, white rounded list shells.
 */

export function BillingHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  // Outside a mess route (the kitchen's own pages) there is no mess name to show above the title.
  const mess = useContext(MessContext);
  return (
    <div className="flex flex-wrap items-end gap-3.5">
      <div className="mr-auto min-w-0">
        {mess ? <p className="truncate text-[0.8125rem] font-semibold text-brand-700">{mess.membership.messName}</p> : null}
        <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">{title}</h1>
        {description ? <p className="mt-2 max-w-2xl text-sm text-[#5b524a]">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

export const TILE_TONES = {
  brand: "bg-brand-50 text-brand-700",
  leaf: "bg-[#e3efe0] text-leaf-dark",
  amber: "bg-[#fbf0d9] text-[#8a5a12]",
  stone: "bg-[#f3ece2] text-[#5b524a]",
  blue: "bg-[#eef0f7] text-[#3b4a7a]",
} as const;
export type TileTone = keyof typeof TILE_TONES;

const tileClass = (picked: boolean) =>
  `flex min-w-0 flex-col gap-2.5 rounded-3xl border px-4 py-[1.125rem] text-left sm:px-5 transition-[background-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_30px_-24px_rgba(37,37,37,0.45)] ${
    picked ? "border-leaf bg-leaf text-white" : "border-[#efe6da] bg-white text-charcoal"
  }`;

function TileBody({ label, value, hint, icon: I, tone, picked }: { label: string; value: ReactNode; hint?: ReactNode; icon: Icon; tone: TileTone; picked: boolean }) {
  return (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className={`text-[0.8125rem] font-semibold ${picked ? "text-[#e3efe0]" : "text-[#5b524a]"}`}>{label}</span>
        <span aria-hidden="true" className={`grid size-[2.125rem] shrink-0 place-items-center rounded-xl ${picked ? "bg-white/12 text-white" : TILE_TONES[tone]}`}>
          <I className="size-[1.0625rem]" />
        </span>
      </span>
      <span className="font-display text-[clamp(1.25rem,5.5vw,1.875rem)] leading-none font-semibold tabular-nums">{value ?? <span className={picked ? "text-white/50" : "text-stone-300"}>–</span>}</span>
      {hint ? <span className={`text-xs ${picked ? "text-[#e3efe0]" : "text-[#6b6158]"}`}>{hint}</span> : null}
    </>
  );
}

/** A count tile that is also a filter (aria-pressed). */
export function FilterTile(props: { label: string; value: ReactNode; hint?: ReactNode; icon: Icon; tone: TileTone; picked: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={props.picked} onClick={props.onPick} className={tileClass(props.picked)}>
      <TileBody {...props} />
    </button>
  );
}

/** A count tile that leads to another page. */
export function LinkTile(props: { label: string; value: ReactNode; hint?: ReactNode; icon: Icon; tone: TileTone; to: string }) {
  return (
    <Link to={props.to} className={tileClass(false)}>
      <TileBody {...props} picked={false} />
    </Link>
  );
}

export function TileRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
      {children}
    </div>
  );
}

/** The pill switch (Menus, Students): one choice of a few. */
export function Segmented<T extends string>({ label, options, value, onChange, size = "md" }: { label: string; options: ReadonlyArray<{ value: T; label: ReactNode }>; value: T; onChange: (v: T) => void; size?: "md" | "sm" }) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap rounded-full bg-[#f3ece2] p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`rounded-full transition-colors ${size === "sm" ? "px-3 py-1 text-xs" : "px-4 py-1.5 text-[0.8125rem]"} ${
            o.value === value ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "font-medium text-[#5b524a] hover:text-charcoal"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchPill({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const id = useId();
  return (
    <div className="relative min-w-56 flex-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="pointer-events-none absolute top-1/2 left-4 size-[1.0625rem] -translate-y-1/2 text-[#9a8f84]">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="min-h-12 w-full rounded-full border border-[#e7ddd0] bg-white pr-4 pl-11 text-sm text-charcoal placeholder:text-[#9a8f84] focus:border-brand-600 focus:ring-2 focus:ring-brand-100 focus:outline-none"
      />
    </div>
  );
}

/** A white rounded panel with a serif heading; it is a named region. */
export function Panel({ title, actions, children, className = "", bodyClass = "px-5 pb-5", tone = "white" }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; tone?: "white" | "cream" }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`rounded-3xl border ${tone === "cream" ? "border-[#f3ece2] bg-cream" : "border-[#efe6da] bg-white"} ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-[1.125rem] pb-3">
        <h2 id={id} className="font-display text-xl font-semibold text-charcoal">
          {title}
        </h2>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export const listShell = "divide-y divide-[#f3ece2] overflow-hidden rounded-3xl border border-[#efe6da] bg-white";
export const groupHeader = "bg-cream px-5 py-2 font-display text-[0.9375rem] font-semibold text-brand-700";

const PILL_TONES = {
  due: "bg-brand-50 text-brand-700",
  credit: "bg-[#e3efe0] text-leaf-dark",
  leaf: "bg-[#e3efe0] text-leaf-dark",
  amber: "bg-[#fbf0d9] text-[#8a5a12]",
  stone: "bg-[#f3ece2] text-[#5b524a]",
  dark: "bg-charcoal text-white",
  blue: "bg-[#eef0f7] text-[#3b4a7a]",
} as const;
export type PillTone = keyof typeof PILL_TONES;

export function Pill({ tone, children, className = "" }: { tone: PillTone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${PILL_TONES[tone]} ${className}`}>{children}</span>;
}

export function Avatar({ id, name, size = "md" }: { id: string; name: string; size?: "md" | "sm" }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full font-semibold ${size === "md" ? "size-10 text-sm" : "size-8 text-xs"} ${avatarTone(id)}`}>
      {initials(name)}
    </span>
  );
}

/** Pick a student first, then the caller opens its own dialog for them (Record payment, Assign a plan). */
export function PickStudentDialog({ title, students, submitLabel, onClose, onPick }: { title: string; students: Array<{ value: string; label: string }>; submitLabel: string; onClose: () => void; onPick: (s: { value: string; label: string }) => void }) {
  const [value, setValue] = useState(students[0]?.value ?? "");
  return (
    <FormDialog
      title={title}
      onClose={onClose}
      pending={false}
      error={null}
      submitLabel={submitLabel}
      submitDisabled={!value}
      onSubmit={() => {
        const s = students.find((x) => x.value === value);
        if (s) onPick(s);
      }}
    >
      {students.length === 0 ? <p>No student to choose.</p> : <Select label="Student" value={value} onChange={setValue} options={students} />}
    </FormDialog>
  );
}

/** Whole days from `a` to `b` (calendar dates). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
