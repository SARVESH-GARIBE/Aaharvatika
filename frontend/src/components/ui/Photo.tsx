import { useEffect, useRef, useState, type ReactNode } from "react";

interface PhotoProps {
  /** null shows the placeholder only. */
  src: string | null;
  /** Tailwind aspect class: the box keeps this shape before, during and after loading (no layout shift). */
  aspect?: string;
  className?: string;
  /** Shown on the placeholder (while loading, without a photo, or if it fails). */
  placeholder?: ReactNode;
  /** Above-the-fold images load at once; everything else waits until it scrolls near. */
  priority?: boolean;
  /** Cover the whole positioned parent (for full-bleed cards) instead of keeping an aspect ratio. */
  fill?: boolean;
  /** Extra classes for the <img> (e.g. a hover zoom). */
  imgClassName?: string;
  /** "dark" for a placeholder under light text. */
  tone?: "light" | "dark";
}

/**
 * A decorative photo (alt="" and hidden from screen readers): it illustrates a category and never stands
 * for a real menu item. Fades in when loaded; falls back to a soft placeholder if it is missing or fails.
 */
export function Photo({ src, aspect = "aspect-[4/3]", className = "", placeholder, priority = false, fill = false, imgClassName = "", tone = "light" }: PhotoProps) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const img = useRef<HTMLImageElement>(null);

  // A cached image can finish before React attaches onLoad.
  useEffect(() => {
    setState("loading");
    if (img.current?.complete && img.current.naturalWidth > 0) setState("loaded");
  }, [src]);

  return (
    <div
      aria-hidden="true"
      className={`overflow-hidden ${fill ? "absolute inset-0" : `relative ${aspect}`} ${tone === "dark" ? "bg-gradient-to-br from-charcoal-soft to-charcoal" : "bg-gradient-to-br from-brand-50 to-canvas"} ${className}`}
    >
      <div className={`absolute inset-0 grid place-items-center transition-opacity duration-300 ${tone === "dark" ? "text-white/25" : "text-brand-300"} ${state === "loaded" ? "opacity-0" : "opacity-100"}`}>
        {placeholder ?? <BowlGlyph />}
      </div>
      {src && state !== "failed" ? (
        <img
          ref={img}
          src={src}
          alt=""
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => setState("loaded")}
          onError={() => setState("failed")}
          className={`absolute inset-0 size-full object-cover transition-[opacity,transform] duration-300 ${state === "loaded" ? "opacity-100" : "opacity-0"} ${imgClassName}`}
        />
      ) : null}
    </div>
  );
}

function BowlGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="size-9">
      <path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0Z" />
      <path d="M8 19.5h8M12 8.5c0-2.5 1.6-4.3 4.2-4.8-.2 2.8-1.8 4.5-4.2 4.8Z" />
    </svg>
  );
}
