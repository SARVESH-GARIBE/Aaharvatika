import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ImageSurface } from "../../components/ui/ImageSurface";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { glassDark, linkClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { PublishedMenuDay } from "../../features/kitchen/PublishedMenuDay";
import { useKitchenMenus } from "../../features/kitchen/kitchen.queries";
import { kitchenSummary } from "../../features/kitchen/menu-status";
import { IMAGES } from "../../lib/images";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

const REFUSALS: Record<string, { title: string; text: string }> = {
  NOT_FOUND: { title: "No kitchen is linked to this account", text: "Ask your messwala to add you to their mess as kitchen staff." },
  KITCHEN_MESS_AMBIGUOUS: {
    title: "This account is linked to more than one kitchen",
    text: "A kitchen account can work for one mess at a time. Ask your messwala to fix this; you cannot choose a mess here.",
  },
  MESS_NOT_ACTIVE: { title: "This mess is not active yet", text: "Menus appear here once the mess has been approved." },
  MESS_SUSPENDED: { title: "This mess is suspended", text: "Menus cannot be shown while the mess is suspended." },
};

/** Today and the next six days of PUBLISHED menus for the kitchen's own mess, refreshed every minute. */
export function KitchenMenuPage() {
  const menus = useKitchenMenus();
  const isMesswala = (useMe().data?.memberships ?? []).some((m) => m.role === "MESSWALA");

  if (menus.isPending) return <ListSkeleton label="Loading menus…" rows={3} />;
  if (menus.isError) {
    const refusal = menus.error instanceof ApiError ? REFUSALS[menus.error.code] : undefined;
    if (refusal) {
      return (
        <div className="space-y-3">
          <Alert tone={menus.error instanceof ApiError && menus.error.code === "NOT_FOUND" ? "info" : "warning"} title={refusal.title}>
            {refusal.text}
          </Alert>
          {isMesswala ? (
            <Link to="/" className={linkClass}>
              Go to the Messwala Panel
            </Link>
          ) : null}
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load menus">
          {describeError(menus.error).message}
        </Alert>
        <Button onClick={() => void menus.refetch()}>Try again</Button>
      </div>
    );
  }

  const data = menus.data;
  const summary = kitchenSummary(data);
  return (
    <div className="space-y-8">
      {/* Full-bleed kitchen photo with the page title and today's figures floating above it. */}
      <ImageSurface src={IMAGES.website.kitchen} position="object-[center_40%]" shade="soft" className="flex min-h-[17rem] items-end p-3 sm:min-h-[20rem] sm:p-5">
        <div className={`${glassDark} w-full max-w-2xl space-y-4 p-5`}>
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-200">{data.mess.name}</p>
            <h1 className="text-2xl font-semibold text-white sm:text-[1.65rem]">Menus</h1>
            <p className="text-sm text-white/85">What students will be served, as published by the messwala. A menu is final 30 minutes before its service starts.</p>
          </div>
          <dl className="grid grid-cols-3 gap-3 border-t border-white/15 pt-4">
            <div>
              <dt className="text-xs text-white/75">Published today</dt>
              <dd className="text-xl font-semibold text-white">{summary.todayCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-white/75">Final today</dt>
              <dd className="text-xl font-semibold text-white">{summary.todayFinal}</dd>
            </div>
            <div>
              <dt className="text-xs text-white/75">Next final</dt>
              <dd className="text-sm font-semibold text-white">{summary.nextFinal ? `${summary.nextFinal.meal} · ${summary.nextFinal.at}` : "—"}</dd>
            </div>
          </dl>
        </div>
      </ImageSurface>
      {data.days.map((day) => (
        <PublishedMenuDay key={day.date} day={day} businessDate={data.businessDate} timeZone={data.timeZone} />
      ))}
    </div>
  );
}
