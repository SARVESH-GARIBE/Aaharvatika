import type { ElementType, ReactNode } from "react";
import { Photo } from "./Photo";

type Shade = "none" | "soft" | "bottom" | "top-bottom";

const SHADES: Record<Shade, string> = {
  none: "",
  // Only a hint, so floating panels separate from bright photos.
  soft: "bg-gradient-to-b from-black/25 via-transparent to-black/35",
  bottom: "bg-gradient-to-t from-black/70 via-black/20 via-45% to-transparent",
  "top-bottom": "bg-gradient-to-b from-black/45 via-transparent via-40% to-black/55",
};

interface ImageSurfaceProps {
  /** The photo (decorative); null shows a dark placeholder. */
  src: string | null;
  /** Tailwind object-position class, e.g. "object-[center_70%]". */
  position?: string;
  shade?: Shade;
  /** A gentle zoom of the photo while the surface is hovered. */
  hoverZoom?: boolean;
  /** Extra filter on the photo (e.g. "grayscale-[55%]" for read-only states). */
  imgFilter?: string;
  as?: ElementType;
  role?: string;
  className?: string;
  children: ReactNode;
  [aria: `aria-${string}`]: string | undefined;
}

/**
 * A rounded container whose photo covers it edge to edge (object-fit: cover), with content floating above.
 * The photo is clipped to the rounded corners; text sits on frosted panels (see glassDark / glassLight).
 */
export function ImageSurface({ src, position = "object-center", shade = "soft", hoverZoom = false, imgFilter = "", as: Tag = "div", className = "", children, ...rest }: ImageSurfaceProps) {
  return (
    <Tag
      {...rest}
      className={`group relative isolate overflow-hidden rounded-xl bg-charcoal text-white shadow-card ring-1 ring-black/5 transition-[transform,box-shadow] duration-300 ease-out [transform:translateZ(0)] [&_:focus-visible]:outline-white ${hoverZoom ? "hover:-translate-y-0.5 hover:shadow-raised" : ""} ${className}`}
    >
      <Photo src={src} fill tone="dark" className="-z-10" imgClassName={`${position} ${hoverZoom ? "duration-700 ease-out group-hover:scale-[1.04]" : ""} ${imgFilter}`} />
      {shade !== "none" ? <div aria-hidden="true" className={`absolute inset-0 -z-10 ${SHADES[shade]}`} /> : null}
      {children}
    </Tag>
  );
}
