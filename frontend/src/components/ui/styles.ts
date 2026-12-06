/**
 * Shared class names for the design system, so every form control, card and link looks the same.
 * Colours, radii and shadows come from the tokens in index.css.
 */

/** Shape, spacing and focus of every form control, without a border colour (the caller adds the normal or error one). */
export const controlBase =
  "block min-h-11 w-full rounded-md border bg-white px-3.5 text-sm text-charcoal shadow-card transition-[border-color,box-shadow] duration-150 placeholder:text-slate-400 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-100 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-canvas disabled:text-slate-500";

/** Text inputs, selects and textareas. */
export const inputClass = `${controlBase} border-line-strong hover:border-slate-400 aria-[invalid=true]:border-red-600`;

export const textareaClass = `${inputClass} py-2.5`;

export const labelClass = "mb-1.5 block text-sm font-medium text-charcoal";

export const hintClass = "mt-1.5 text-xs text-slate-500";

export const fieldErrorClass = "mt-1.5 text-sm text-red-700";

/** A white surface on the warm background. */
export const cardClass = "rounded-lg border border-line bg-white shadow-card";

/** Inline text links. */
export const linkClass = "font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost" | "glass";
export type ButtonSize = "md" | "sm" | "xs" | "icon";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  // The main action of a screen: terracotta and pill-shaped.
  primary: "rounded-full bg-brand-600 text-white shadow-card hover:bg-brand-700 active:bg-brand-800",
  secondary: "rounded-md border border-line-strong bg-white text-charcoal shadow-card hover:border-slate-400 hover:bg-canvas active:bg-line",
  danger: "rounded-full bg-red-700 text-white shadow-card hover:bg-red-800 active:bg-red-900",
  ghost: "rounded-md text-slate-700 hover:bg-charcoal/5 hover:text-charcoal active:bg-charcoal/10",
  /** For actions placed over a photo: frosted, white text, soft edge. */
  glass: "rounded-md bg-white/15 text-white ring-1 ring-inset ring-white/30 backdrop-blur-sm hover:bg-white/25 active:bg-white/30",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  md: "min-h-11 px-5 py-2 text-sm",
  sm: "min-h-9 px-3.5 py-1.5 text-sm",
  /** Dense action rows (e.g. inside a compact card panel). */
  xs: "min-h-8 px-3 py-1 text-[0.8125rem]",
  /** A square, round button holding only an icon (it must have an aria-label). */
  icon: "size-9 shrink-0 p-0",
};

/** The look of a button, for <button> and for links that act as buttons. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md"): string {
  return `inline-flex select-none items-center justify-center gap-2 font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] disabled:pointer-events-none disabled:opacity-55 ${BUTTON_SIZES[size]} ${BUTTON_VARIANTS[variant]}`;
}

/**
 * Floating panels over photos (full-bleed image surfaces). Frosted, softly bordered, rounded; they keep text
 * readable without hiding the picture behind a heavy overlay.
 */
export const glassDark = "rounded-lg bg-charcoal/55 text-white ring-1 ring-inset ring-white/15 shadow-raised backdrop-blur-md";
export const glassLight = "rounded-xl bg-white/85 text-charcoal ring-1 ring-inset ring-white/70 shadow-dialog backdrop-blur-md";

/** Light frosted panel over photos: white at 65 %, 16 px blur, a soft light border, charcoal text. */
export const glassWhite = "rounded-lg bg-white/65 text-charcoal ring-1 ring-inset ring-white/70 shadow-card backdrop-blur-[16px]";
