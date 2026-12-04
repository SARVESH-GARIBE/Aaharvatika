import type { MembershipSummary } from "@aaharvatika/shared";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { useMe } from "../../features/auth/auth.hooks";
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
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {choices.length > 1 ? (
        <>
          <label htmlFor="mess-switcher" className="text-xs font-medium uppercase tracking-wide text-slate-500">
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
            className="min-h-10 max-w-[16rem] rounded-md border border-slate-300 bg-white px-2 text-sm font-medium text-slate-900"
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
          <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Mess</span>
          <span className="text-sm font-semibold text-slate-900">{membership.messName}</span>
        </>
      )}
      {note ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">{note.replace(" — ", "")}</span> : null}
      {refreshFailed ? (
        <span role="status" className="text-xs text-amber-800">
          Could not refresh your messes
        </span>
      ) : null}
    </div>
  );
}
