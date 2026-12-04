import { PERMISSIONS } from "@aaharvatika/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { can } from "../../features/auth/permissions";
import { useMess } from "../../routes/mess-context";
import { MessSwitcher } from "./MessSwitcher";

/** The Messwala Panel frame: which mess, where to go, who is signed in. */
export function MesswalaLayout() {
  const { membership } = useMess();
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const logout = useLogout();

  // Leaving a mess stops its requests still in flight and forgets everything cached for it, so
  // students of one mess are neither kept around nor filled in late while looking at another.
  const previousMess = useRef(membership.messId);
  useEffect(() => {
    if (previousMess.current !== membership.messId) {
      const left = ["mess", previousMess.current] as const;
      void client.cancelQueries({ queryKey: left });
      client.removeQueries({ queryKey: left });
      previousMess.current = membership.messId;
    }
  }, [membership.messId, client]);

  const base = `/m/${encodeURIComponent(membership.messId)}`;
  const navLink = ({ isActive }: { isActive: boolean }) =>
    `rounded-md px-3 py-2 text-sm font-medium ${isActive ? "bg-emerald-100 text-emerald-900" : "text-slate-700 hover:bg-slate-100"}`;

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <span className="text-lg font-semibold text-emerald-900">Aaharvatika</span>

          <MessSwitcher />

          <nav aria-label="Main" className="flex gap-1">
            {can(membership.role, PERMISSIONS.STUDENTS_VIEW) ? (
              <NavLink to={`${base}/students`} className={navLink}>
                Students
              </NavLink>
            ) : null}
          </nav>

          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-sm text-slate-600 sm:inline">{me.data?.user.name}</span>
            <Button
              variant="ghost"
              loading={logout.isPending}
              onClick={() =>
                logout.mutate(undefined, {
                  onSettled: () => void navigate("/login", { replace: true }),
                  onError: () => toast.show("error", "Could not reach the server. You may still be signed in on the server."),
                })
              }
            >
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">
        {membership.role === "KITCHEN_STAFF" ? (
          <Alert tone="info" title="Kitchen Staff Interface">
            The Kitchen Staff Interface is not available yet. Messwalas manage students from this panel.
          </Alert>
        ) : (
          // Keyed by mess: switching starts every screen afresh, so no search text, dialog or other
          // local state from one mess can carry over to the next.
          <Fragment key={membership.messId}>
            <Outlet />
          </Fragment>
        )}
      </main>
    </div>
  );
}
