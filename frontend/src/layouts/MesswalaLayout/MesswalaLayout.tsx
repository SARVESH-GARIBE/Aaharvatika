import { PERMISSIONS } from "@aaharvatika/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { BellIcon, BoxIcon, CalendarIcon, ChartIcon, ClipboardCheckIcon, CloseIcon, GridIcon, LogoMark, LogoutIcon, MenuIcon, ReceiptIcon, UsersIcon, WalletIcon, WarningIcon } from "../../components/ui/icons";
import { Link } from "react-router";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { can } from "../../features/auth/permissions";
import { useMess } from "../../routes/mess-context";
import { RouteFallback } from "../../routes/lazy-page";
import { GuardedNavLink, UnsavedChangesProvider } from "../../routes/unsaved-changes";
import { MessSwitcher } from "./MessSwitcher";

const ROLE_LABEL = { MESSWALA: "Messwala", KITCHEN_STAFF: "Kitchen staff", STUDENT: "Student" } as const;

/** The navigation item style: white on charcoal, terracotta when active. */
export const NAV_ACTIVE = "bg-brand-600 text-white shadow-card";
const navItem = (active: boolean) =>
  `group flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors duration-150 ${
    active ? NAV_ACTIVE : "text-white/75 hover:bg-white/8 hover:text-white"
  }`;

/** The Messwala Panel frame: which mess, where to go, who is signed in. */
export function MesswalaLayout() {
  const { membership } = useMess();
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const logout = useLogout();
  const { pathname } = useLocation();
  const [navOpen, setNavOpen] = useState(false);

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

  // The mobile drawer closes after every navigation, and the page behind it does not scroll while open.
  useEffect(() => setNavOpen(false), [pathname]);
  useEffect(() => {
    if (!navOpen) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, [navOpen]);
  useEffect(() => {
    if (!navOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNavOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [navOpen]);

  // A short fade when the screen changes. The page is not re-mounted (no lost state, no refetch).
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = content.current;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!el || reduce || typeof el.animate !== "function") return;
    el.animate([{ opacity: 0.4, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  }, [pathname]);

  const base = `/m/${encodeURIComponent(membership.messId)}`;
  // "Menus" covers the calendar, day, publishing and history pages, but not the templates (they have their own link).
  const inMenus = pathname.startsWith(`${base}/menus/`) && !pathname.startsWith(`${base}/menus/templates`);
  const name = me.data?.user.name ?? "";

  // Kitchen staff never use the Messwala Panel: an /m/… address for a kitchen membership goes to the kitchen.
  if (membership.role === "KITCHEN_STAFF") return <Navigate to="/kitchen/menu" replace />;

  return (
    // Main navigation asks before leaving a screen with unsaved edits (e.g. the template editor).
    <UnsavedChangesProvider>
      <a href="#main-content" className="sr-only rounded-full bg-white text-sm font-medium text-charcoal shadow-raised focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:px-5 focus:py-2.5">
        Skip to content
      </a>
      <div className="min-h-screen lg:pl-64">
        {navOpen ? <div aria-hidden="true" className="fixed inset-0 z-30 animate-fade-in bg-charcoal/40 lg:hidden" onClick={() => setNavOpen(false)} /> : null}

        <aside
          id="app-sidebar"
          className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-charcoal text-white [&_:focus-visible]:outline-white transition-transform duration-200 ease-out lg:visible lg:translate-x-0 ${
            navOpen ? "visible translate-x-0 shadow-dialog" : "invisible -translate-x-full"
          }`}
        >
          <div className="flex h-16 items-center gap-3 px-5">
            <LogoMark />
            <div className="leading-tight">
              <span className="block text-base font-semibold tracking-tight">Aaharvatika</span>
              <span className="block text-xs text-white/70">Messwala Panel</span>
            </div>
            <button type="button" aria-label="Close menu" onClick={() => setNavOpen(false)} className="ml-auto grid size-9 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white lg:hidden">
              <CloseIcon />
            </button>
          </div>

          <nav aria-label="Main" className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
            {can(membership.role, PERMISSIONS.MEALS_VIEW) ? (
              <NavGroup label="Daily">
                <GuardedNavLink to={`${base}/today`} className={({ isActive }) => navItem(isActive)}>
                  <ClipboardCheckIcon className="size-5 shrink-0" />
                  Today
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MENUS_MANAGE) || can(membership.role, PERMISSIONS.MEMBERS_MANAGE) ? (
              <NavGroup label="Mess">
                {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/setup`} className={({ isActive }) => navItem(isActive)}>
                    <GridIcon className="size-5 shrink-0" />
                    Mess setup
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/closures`} className={({ isActive }) => navItem(isActive)}>
                    <CalendarIcon className="size-5 shrink-0" />
                    Closures and holidays
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.MEMBERS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/staff`} className={({ isActive }) => navItem(isActive)}>
                    <UsersIcon className="size-5 shrink-0" />
                    Staff
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.AUDIT_VIEW) ? (
                  <GuardedNavLink to={`${base}/activity`} className={({ isActive }) => navItem(isActive)}>
                    <ClipboardCheckIcon className="size-5 shrink-0" />
                    Activity
                  </GuardedNavLink>
                ) : null}
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.STUDENTS_VIEW) ? (
              <NavGroup label="People">
                <GuardedNavLink to={`${base}/students`} className={({ isActive }) => navItem(isActive)}>
                  <UsersIcon className="size-5 shrink-0" />
                  Students
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/whatsapp`} className={({ isActive }) => navItem(isActive)}>
                  <BellIcon className="size-5 shrink-0" />
                  WhatsApp
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
              <NavGroup label="Menus">
                <GuardedNavLink to={`${base}/menus`} end className={({ isActive }) => navItem(isActive || inMenus)}>
                  <CalendarIcon className="size-5 shrink-0" />
                  Menus
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/menu`} className={({ isActive }) => navItem(isActive)}>
                  <ClipboardCheckIcon className="size-5 shrink-0" />
                  Published menu
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/menus/templates`} className={({ isActive }) => navItem(isActive)}>
                  <GridIcon className="size-5 shrink-0" />
                  Menu templates
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MEALS_VIEW) ? (
              <NavGroup label="Meals">
                <GuardedNavLink to={`${base}/collections`} className={({ isActive }) => navItem(isActive)}>
                  <ClipboardCheckIcon className="size-5 shrink-0" />
                  Meal collections
                </GuardedNavLink>
                {can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE) ? (
                  <GuardedNavLink to={`${base}/shortages`} className={({ isActive }) => navItem(isActive)}>
                    <WarningIcon className="size-5 shrink-0" />
                    Shortages
                  </GuardedNavLink>
                ) : null}
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.INVENTORY_MANAGE) ? (
              <NavGroup label="Stock">
                <GuardedNavLink to={`${base}/inventory`} className={({ isActive }) => navItem(isActive)}>
                  <BoxIcon className="size-5 shrink-0" />
                  Inventory
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.BILLING_VIEW) ? (
              <NavGroup label="Billing">
                <GuardedNavLink to={`${base}/billing`} end className={({ isActive }) => navItem(isActive)}>
                  <WalletIcon className="size-5 shrink-0" />
                  Billing overview
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/analytics`} className={({ isActive }) => navItem(isActive)}>
                  <ChartIcon className="size-5 shrink-0" />
                  Analytics
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/reports`} className={({ isActive }) => navItem(isActive)}>
                  <ReceiptIcon className="size-5 shrink-0" />
                  Monthly report
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/accounts`} className={({ isActive }) => navItem(isActive)}>
                  <UsersIcon className="size-5 shrink-0" />
                  Student accounts
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/adjustments`} className={({ isActive }) => navItem(isActive)}>
                  <ClipboardCheckIcon className="size-5 shrink-0" />
                  Meal adjustments
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/cycles`} className={({ isActive }) => navItem(isActive || pathname.startsWith(`${base}/billing/statements`))}>
                  <ReceiptIcon className="size-5 shrink-0" />
                  Billing cycles
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/subscriptions`} className={({ isActive }) => navItem(isActive)}>
                  <CalendarIcon className="size-5 shrink-0" />
                  Subscriptions
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/plans`} className={({ isActive }) => navItem(isActive || pathname.startsWith(`${base}/billing/items`))}>
                  <GridIcon className="size-5 shrink-0" />
                  Plans &amp; items
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/policy`} className={({ isActive }) => navItem(isActive)}>
                  <ReceiptIcon className="size-5 shrink-0" />
                  Billing policy
                </GuardedNavLink>
              </NavGroup>
            ) : null}
          </nav>

          <div className="border-t border-white/10 px-5 py-4 text-xs text-white/65">Students use WhatsApp: there is no student sign-in.</div>
        </aside>

        <header className="sticky top-0 z-20 border-b border-line bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/75">
          <div className="mx-auto flex min-h-16 max-w-6xl items-center gap-x-2 px-3 py-2 sm:gap-x-3 sm:px-6">
            <button
              type="button"
              aria-label="Open menu"
              aria-controls="app-sidebar"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(true)}
              className="grid size-10 place-items-center rounded-md text-charcoal hover:bg-charcoal/5 lg:hidden"
            >
              <MenuIcon />
            </button>

            <MessSwitcher />

            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              {/* A suspended mess refuses every request, so there is nothing to show. */}
              {membership.messStatus === "SUSPENDED" ? null : (
                <NotificationBell key={membership.messId} messId={membership.messId} centreHref={`/m/${membership.messId}/notifications`} />
              )}
              <div className="flex items-center gap-2.5 rounded-full py-1 pl-1 pr-1 sm:pr-3">
                <span aria-hidden="true" className="grid size-9 place-items-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700 ring-1 ring-brand-100">
                  {initials(name)}
                </span>
                <span className="hidden leading-tight sm:block">
                  <span className="block text-sm font-medium text-charcoal">{name}</span>
                  <span className="block text-xs text-slate-600">{ROLE_LABEL[membership.role]}</span>
                </span>
              </div>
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
                className="inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-charcoal/5 hover:text-charcoal disabled:opacity-55"
              >
                <LogoutIcon className="size-5" />
                <span aria-hidden="true" className="hidden sm:inline">
                  Sign out
                </span>
              </button>
            </div>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-6 outline-none sm:px-6 sm:py-8">
          {membership.messStatus === "PENDING" && !pathname.startsWith(`${base}/setup`) ? (
            <Alert tone="warning" title="This mess is waiting for approval" className="mb-5">
              Setup is open: meal times, menus, staff and billing plans.{" "}
              <Link to={`${base}/setup`} className="font-medium underline">
                Finish the mess setup
              </Link>
              . Students can be added once the Aaharvatika operator approves the mess.
            </Alert>
          ) : null}
          <div ref={content}>
            {/* Keyed by mess: switching starts every screen afresh, so no search text, dialog or other
                local state from one mess can carry over to the next. */}
            <Fragment key={membership.messId}>
              <Suspense fallback={<RouteFallback />}>
                <Outlet />
              </Suspense>
            </Fragment>
          </div>
        </main>
      </div>
    </UnsavedChangesProvider>
  );
}

function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="px-3 pb-1 text-[0.7rem] font-semibold uppercase tracking-wider text-white/65">{label}</p>
      {children}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}
