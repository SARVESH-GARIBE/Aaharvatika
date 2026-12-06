import type { MembershipSummary } from "@aaharvatika/shared";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { useMe } from "../../features/auth/auth.hooks";
import { Badge } from "../../components/ui/Badge";
import { useMess } from "../../routes/mess-context";

const STATUS_NOTE: Record<MembershipSummary["messStatus"], string> = {
  ACTIVE: "",
  PENDING: " — pending approval",
  SUSPENDED: " — suspended",
};

/**
 * Always shows which mess is being managed. With one mess it is just the name; with several it is
 * a dropdown. The choices come only from the signed-in user's own memberships, as the server
 * reports them (GET /auth/me), refreshed whenever the dropdown is opened — nothing in the address
 * bar or any request can add to the list. Choosing a mess is only navigation: the session stays,
 * and the server re-checks membership on every request the new screen makes.
 */
export function MessSwitcher() {
  const { membership, memberships } = useMess();
  const me = useMe();
  const navigate = useNavigate();

  // The Messwala Panel manages messes the user is a messwala of (plus the current one, so the
  // control never shows a mess other than the one on screen).
  const choices = useMemo(
    () =>
      memberships
        .filter((m) => m.role === "MESSWALA" || m.messId === membership.messId)
        .sort((a, b) => a.messName.localeCompare(b.messName) || a.messId.localeCompare(b.messId)),
    [memberships, membership.messId],
  );

  const refreshFailed = me.isRefetchError;
  const note = STATUS_NOTE[membership.messStatus];

  return (
    <div className="flex min-w-0 flex-1 items-center gap-x-2.5">
      {choices.length > 1 ? (
        <>
          <label htmlFor="mess-switcher" className="sr-only sm:not-sr-only sm:text-xs sm:font-semibold sm:uppercase sm:tracking-wider sm:text-slate-600">
            Mess
          </label>
          <select
            id="mess-switcher"
            value={membership.messId}
            // Opening the list asks the server for the current memberships, so a mess added, approved
            // or removed in the meantime shows correctly.
            onFocus={() => {
              if (!me.isFetching) void me.refetch();
            }}
            onChange={(event) => {
              const target = choices.find((m) => m.messId === event.target.value);
              if (!target || target.messId === membership.messId) return;
              void navigate(`/m/${encodeURIComponent(target.messId)}/students`);
            }}
            className="min-h-10 w-full max-w-[11rem] cursor-pointer sm:max-w-[16rem] rounded-md border border-line-strong bg-white pl-3 pr-8 text-sm font-semibold text-charcoal shadow-card transition-colors hover:border-slate-400 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-100"
          >
            {choices.map((m) => (
              <option key={m.messId} value={m.messId}>
                {m.messName}
                {STATUS_NOTE[m.messStatus]}
              </option>
            ))}
          </select>
        </>
      ) : (
        <>
          <span className="hidden text-xs font-semibold uppercase tracking-wider text-slate-600 sm:inline">Mess</span>
          <span title={membership.messName} className="max-w-[9.5rem] truncate text-sm font-semibold text-charcoal sm:max-w-xs">
            {membership.messName}
          </span>
        </>
      )}
      {note ? <Badge tone="warning" className="hidden sm:inline-flex">{note.replace(" — ", "")}</Badge> : null}
      {refreshFailed ? (
        <span role="status" className="shrink-0 text-xs text-warning-800">
          <span className="md:hidden" aria-hidden="true">
            Not refreshed
          </span>
          <span className="sr-only md:not-sr-only">Could not refresh your messes</span>
        </span>
      ) : null}
    </div>
  );
}
