import { useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Outlet } from "react-router";
import { LogoMark } from "../../components/ui/icons";
import { Photo } from "../../components/ui/Photo";
import { IMAGES } from "../../lib/images";

/** Frosted warm glass: translucent warm white, moderate blur, a soft edge and shadow; text stays readable. */
const CARD =
  "rounded-2xl border border-white/50 bg-[#fffaf3]/75 text-charcoal shadow-[0_18px_45px_-15px_rgba(0,0,0,0.4)] ring-1 ring-black/5 backdrop-blur-md backdrop-saturate-150";

const VIDEO = `${import.meta.env.BASE_URL}videos/aaharvatika-login`;

/** Desktop only, and only for people who have not asked for reduced motion; everyone else keeps the still photo. */
const VIDEO_QUERY = "(min-width: 1024px) and (prefers-reduced-motion: no-preference)";

function useShowVideo() {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(VIDEO_QUERY);
      media?.addEventListener("change", changed);
      return () => media?.removeEventListener("change", changed);
    },
    () => window.matchMedia?.(VIDEO_QUERY).matches ?? false,
  );
}

/**
 * The sign-in / sign-up frame (photo, brand top-left, card position), used as a layout ROUTE around /login and
 * /signup: it stays mounted when switching between them, so the photo is never reloaded (no black flash).
 */
export function AuthLayout() {
  const showVideo = useShowVideo();
  return (
    <main className="relative isolate flex h-dvh flex-col overflow-hidden bg-charcoal p-4 sm:p-6">
      <Photo src={IMAGES.website.signInHero} fill tone="dark" priority className="-z-10" imgClassName="object-[72%_center]" />
      {/* Not rendered at all when unwanted, so phones never download it. The WHOLE frame is shown (never zoomed or
          cropped), bottom-right; any strip left over is filled with the video's own wall colours and blended in. */}
      {showVideo ? (
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-r from-[#c2b499] to-[#eae1ce]">
          <video
            src={`${VIDEO}.mp4`}
            poster={`${VIDEO}-poster.webp`}
            autoPlay
            muted
            loop
            playsInline
            disablePictureInPicture
            className="absolute right-0 bottom-0 aspect-video w-[min(100%,177.78dvh)] [mask-composite:intersect] [mask-image:linear-gradient(to_bottom,transparent,black_12%),linear-gradient(to_right,transparent,black_8%)]"
          />
        </div>
      ) : null}
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-r from-black/45 via-black/15 to-transparent" />

      <div className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <span className="text-base font-semibold tracking-tight text-white drop-shadow" aria-hidden="true">
          Aaharvatika
        </span>
      </div>

      <div className="flex flex-1 items-center justify-center py-6 lg:justify-start lg:pl-[6vw]">
        <Outlet />
      </div>
    </main>
  );
}

/**
 * The form card: one FIXED size for every auth form (shrinking only to fit short screens), so switching never
 * moves or resizes it. Content is top-aligned; anything taller (errors) scrolls inside the card.
 */
export function AuthShell({ onSubmit, children }: { onSubmit: (event: FormEvent) => void; children: ReactNode }) {
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className={`${CARD} h-[min(30rem,calc(100dvh-9rem))] w-full max-w-sm space-y-4 overflow-y-auto p-6 sm:p-8`}
    >
      {children}
    </form>
  );
}
