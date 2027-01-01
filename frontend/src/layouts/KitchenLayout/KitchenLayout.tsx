import { Suspense } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { BookIcon, HomeIcon, LogoMark, LogoutIcon, ScanIcon } from "../../components/ui/icons";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { RouteFallback } from "../../routes/lazy-page";
import { AssistantWidget } from "../../features/assistant/AssistantWidget";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { KITCHEN_SCOPE } from "../../features/notifications/notifications.api";

/** Touch-friendly tabs with the same soft terracotta tint as the Messwala Panel's navigation. */
const kitchenTab = (active: boolean) =>
  `inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full px-4 text-sm transition-colors duration-150 ${
    active ? "bg-brand-50 font-semibold text-brand-700 [&>svg]:text-brand-600" : "font-medium text-slate-600 hover:bg-charcoal/[0.04] hover:text-charcoal [&>svg]:text-slate-400"
  }`;

/**
 * The Kitchen Staff Interface frame. Deliberately minimal: no mess switcher, no management navigation and
 * no link to any /m/:messId/… screen. The mess name shown comes from the server's own kitchen reads.
 */
export function KitchenLayout() {
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const toast = useToast();
  const name = me.data?.user.name ?? "";
  // Kitchen notifications (menus, closures, shortages) come from the kitchen path: no mess id is ever sent.
  const kitchenMess = me.data?.memberships.find((m) => m.role === "KITCHEN_STAFF")?.messId;

  return (
    <div className="min-h-[calc(100vh-var(--demo-space,0px))]">
      <header className="sticky top-0 z-20 border-b border-line bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/75">
        <div className="mx-auto flex min-h-14 max-w-6xl items-center gap-3 px-4 py-2 sm:px-6">
          <LogoMark className="size-8" />
          <span className="text-[0.95rem] font-semibold tracking-tight">Aaharvatika</span>
          <div className="ml-auto flex items-center gap-2">
            {kitchenMess ? <NotificationBell key={kitchenMess} messId={KITCHEN_SCOPE} centreHref="/kitchen/notifications" /> : null}
            <span className="hidden items-center gap-2 rounded-full bg-canvas py-1 pl-1 pr-3 sm:inline-flex">
              <span aria-hidden="true" className="grid size-7 place-items-center rounded-full bg-brand-600 text-xs font-semibold text-white">
                {(name.trim()[0] ?? "?").toUpperCase()}
              </span>
              <span className="max-w-[10rem] truncate text-sm font-medium text-charcoal">{name}</span>
            </span>
            <button
              type="button"
              aria-label="Sign out"
              disabled={logout.isPending}
              aria-busy={logout.isPending || undefined}
              onClick={() =>
                logout.mutate(undefined, {
                  onSettled: () => void navigate("/login", { replace: true }),
                  onError: () => toast.show("error", "Could not reach the server. You may still be signed in on the server."),
                })
              }
              title="Sign out"
              className="inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-charcoal/5 hover:text-red-700 disabled:opacity-55"
            >
              <LogoutIcon className="size-5" />
              <span aria-hidden="true" className="hidden sm:inline">
                Sign out
              </span>
            </button>
          </div>
        </div>
        {/* Kitchen screens only; nothing links to any /m/:messId/… management screen. */}
        <nav aria-label="Kitchen" className="mx-auto flex max-w-6xl gap-1.5 overflow-x-auto px-4 pb-2.5 sm:px-6">
          <NavLink to="today" className={({ isActive }) => kitchenTab(isActive)}>
            <HomeIcon className="size-[1.15rem]" />
            Today
          </NavLink>
          <NavLink to="collect" className={({ isActive }) => kitchenTab(isActive)}>
            <ScanIcon className="size-[1.15rem]" />
            Collect meals
          </NavLink>
          <NavLink to="qr" className={({ isActive }) => kitchenTab(isActive)}>
            <ScanIcon className="size-[1.15rem]" />
            Kitchen QR
          </NavLink>
          <NavLink to="menu" className={({ isActive }) => kitchenTab(isActive)}>
            <BookIcon className="size-[1.15rem]" />
            Published menus
          </NavLink>
        </nav>
      </header>
      <main id="main-content" className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-6">
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </main>
      {kitchenMess ? <AssistantWidget scope="kitchen" /> : null}
    </div>
  );
}
