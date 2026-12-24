import { Suspense } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { BookIcon, HomeIcon, LogoMark, LogoutIcon, ScanIcon } from "../../components/ui/icons";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { RouteFallback } from "../../routes/lazy-page";
import { AssistantWidget } from "../../features/assistant/AssistantWidget";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { KITCHEN_SCOPE } from "../../features/notifications/notifications.api";

/** Large touch-friendly pill tabs: the picked one is filled terracotta, the way kitchen staff spot it from a distance. */
const kitchenTab = (active: boolean) =>
  `inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm sm:flex-none sm:gap-2 sm:px-5 sm:text-[0.9375rem] transition-colors duration-150 ${
    active ? "bg-brand-600 font-semibold text-white [&>svg]:text-white" : "border border-[#efe6da] bg-white font-medium text-[#5b524a] hover:bg-cream hover:text-charcoal [&>svg]:text-[#6b6158]"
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
  const kitchen = me.data?.memberships.find((m) => m.role === "KITCHEN_STAFF");
  const kitchenMess = kitchen?.messId;

  return (
    <div className="min-h-[calc(100vh-var(--demo-space,0px))]">
      <header className="sticky top-0 z-20 border-b border-[#efe6da] bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/80">
        <div className="mx-auto flex min-h-14 max-w-6xl items-center gap-3 px-4 py-2 sm:px-6">
          <LogoMark className="size-9" />
          <span className="min-w-0 leading-tight">
            <span className="block font-display text-[1.05rem] font-semibold tracking-tight text-charcoal">Aaharvatika</span>
            {kitchen ? (
              <span className="block truncate text-xs font-medium text-[#6b6158]">
                <span>Kitchen · </span>
                <span>{kitchen.messName}</span>
              </span>
            ) : null}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {kitchenMess ? <NotificationBell key={kitchenMess} messId={KITCHEN_SCOPE} centreHref="/kitchen/notifications" /> : null}
            <span className="hidden items-center gap-2 rounded-full border border-[#efe6da] bg-cream py-1 pl-1 pr-3 sm:inline-flex">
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
        <nav aria-label="Kitchen" className="mx-auto flex max-w-6xl gap-1.5 overflow-x-auto px-3 pb-3 sm:gap-2 sm:px-6">
          <NavLink to="today" className={({ isActive }) => kitchenTab(isActive)}>
            <HomeIcon className="size-5 shrink-0" />
            Today
          </NavLink>
          <NavLink to="collect" aria-label="Collect meals" className={({ isActive }) => kitchenTab(isActive)}>
            <ScanIcon className="size-5 shrink-0" />
            <span className="sm:hidden">Collect</span>
            <span className="hidden sm:inline">Collect meals</span>
          </NavLink>
          <NavLink to="menu" aria-label="Published menus" className={({ isActive }) => kitchenTab(isActive)}>
            <BookIcon className="size-5 shrink-0" />
            <span className="sm:hidden">Menus</span>
            <span className="hidden sm:inline">Published menus</span>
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
