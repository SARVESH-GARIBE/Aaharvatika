import { PERMISSIONS } from "@aaharvatika/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import {
  ActivityIcon,
  BookIcon,
  BoxIcon,
  CalendarIcon,
  ChartIcon,
  ChatIcon,
  CheckCircleIcon,
  CloseIcon,
  HomeIcon,
  LayersIcon,
  LogoMark,
  LogoutIcon,
  MenuIcon,
  ReceiptIcon,
  RefreshIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersIcon,
  TagIcon,
  UsersIcon,
  WalletIcon,
  WarningIcon,
} from "../../components/ui/icons";
import { Link } from "react-router";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { AssistantWidget } from "../../features/assistant/AssistantWidget";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { can } from "../../features/auth/permissions";
import { useMess } from "../../routes/mess-context";
import { RouteFallback } from "../../routes/lazy-page";
import { GuardedNavLink, UnsavedChangesProvider } from "../../routes/unsaved-changes";
import { MessSwitcher } from "./MessSwitcher";

const ROLE_LABEL = { MESSWALA: "Messwala", KITCHEN_STAFF: "Kitchen staff", STUDENT: "Student" } as const;

/** The navigation item style: quiet text, a soft terracotta tint when active. */
export const NAV_ACTIVE = "bg-brand-50 font-semibold text-brand-700 [&>svg]:text-brand-600";
const ICON = "size-[1.15rem] shrink-0";
const navItem = (active: boolean) =>
  `flex min-h-9 items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-150 ${
    active ? NAV_ACTIVE : "font-medium text-slate-600 hover:bg-charcoal/[0.04] hover:text-charcoal [&>svg]:text-slate-400 hover:[&>svg]:text-slate-600"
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
          className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-white transition-transform duration-200 ease-out lg:visible lg:translate-x-0 ${
            navOpen ? "visible translate-x-0 shadow-dialog" : "invisible -translate-x-full"
          }`}
        >
          <div className="flex h-14 shrink-0 items-center gap-2.5 px-4">
            <LogoMark className="size-8" />
            <span className="text-[0.95rem] font-semibold tracking-tight text-charcoal">Aaharvatika</span>
            <button type="button" aria-label="Close menu" onClick={() => setNavOpen(false)} className="ml-auto grid size-9 place-items-center rounded-full text-slate-500 transition-colors hover:bg-charcoal/5 hover:text-charcoal lg:hidden">
              <CloseIcon />
            </button>
          </div>

          <nav aria-label="Main" className="flex-1 space-y-4 overflow-y-auto px-3 pb-4 pt-2">
            {can(membership.role, PERMISSIONS.MEALS_VIEW) ? (
              <NavGroup>
                <GuardedNavLink to={`${base}/today`} className={({ isActive }) => navItem(isActive)}>
                  <HomeIcon className={ICON} />
                  Today
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.STUDENTS_VIEW) ? (
              <NavGroup label="People">
                <GuardedNavLink to={`${base}/students`} className={({ isActive }) => navItem(isActive)}>
                  <UsersIcon className={ICON} />
                  Students
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/whatsapp`} className={({ isActive }) => navItem(isActive)}>
                  <ChatIcon className={ICON} />
                  WhatsApp
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
              <NavGroup label="Menus">
                <GuardedNavLink to={`${base}/menus`} end className={({ isActive }) => navItem(isActive || inMenus)}>
                  <CalendarIcon className={ICON} />
                  Menus
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/menu`} className={({ isActive }) => navItem(isActive)}>
                  <BookIcon className={ICON} />
                  Published menu
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/menus/templates`} className={({ isActive }) => navItem(isActive)}>
                  <LayersIcon className={ICON} />
                  Menu templates
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MEALS_VIEW) || can(membership.role, PERMISSIONS.INVENTORY_MANAGE) ? (
              <NavGroup label="Meals">
                {can(membership.role, PERMISSIONS.MEALS_VIEW) ? (
                  <GuardedNavLink to={`${base}/collections`} className={({ isActive }) => navItem(isActive)}>
                    <CheckCircleIcon className={ICON} />
                    Meal collections
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE) ? (
                  <GuardedNavLink to={`${base}/shortages`} className={({ isActive }) => navItem(isActive)}>
                    <WarningIcon className={ICON} />
                    Shortages
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.ATTENDANCE_MANAGE) ? (
                  <GuardedNavLink to={`${base}/attendance`} className={({ isActive }) => navItem(isActive)}>
                    <CheckCircleIcon className={ICON} />
                    Attendance
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.INVENTORY_MANAGE) ? (
                  <GuardedNavLink to={`${base}/inventory`} className={({ isActive }) => navItem(isActive)}>
                    <BoxIcon className={ICON} />
                    Inventory
                  </GuardedNavLink>
                ) : null}
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.BILLING_VIEW) ? (
              <NavGroup label="Billing">
                <GuardedNavLink to={`${base}/billing`} end className={({ isActive }) => navItem(isActive)}>
                  <WalletIcon className={ICON} />
                  Billing overview
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/accounts`} className={({ isActive }) => navItem(isActive)}>
                  <UsersIcon className={ICON} />
                  Student accounts
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/subscriptions`} className={({ isActive }) => navItem(isActive)}>
                  <CalendarIcon className={ICON} />
                  Subscriptions
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/adjustments`} className={({ isActive }) => navItem(isActive)}>
                  <SlidersIcon className={ICON} />
                  Meal adjustments
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/cycles`} className={({ isActive }) => navItem(isActive || pathname.startsWith(`${base}/billing/statements`))}>
                  <RefreshIcon className={ICON} />
                  Billing cycles
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/plans`} className={({ isActive }) => navItem(isActive || pathname.startsWith(`${base}/billing/items`))}>
                  <TagIcon className={ICON} />
                  Plans &amp; items
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/billing/policy`} className={({ isActive }) => navItem(isActive)}>
                  <ShieldIcon className={ICON} />
                  Billing policy
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.BILLING_VIEW) ? (
              <NavGroup label="Insights">
                <GuardedNavLink to={`${base}/analytics`} className={({ isActive }) => navItem(isActive)}>
                  <ChartIcon className={ICON} />
                  Analytics
                </GuardedNavLink>
                <GuardedNavLink to={`${base}/reports`} className={({ isActive }) => navItem(isActive)}>
                  <ReceiptIcon className={ICON} />
                  Monthly report
                </GuardedNavLink>
              </NavGroup>
            ) : null}
            {can(membership.role, PERMISSIONS.MENUS_MANAGE) || can(membership.role, PERMISSIONS.MEMBERS_MANAGE) ? (
              <NavGroup label="Mess">
                {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/setup`} className={({ isActive }) => navItem(isActive)}>
                    <SettingsIcon className={ICON} />
                    Mess setup
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.MENUS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/closures`} className={({ isActive }) => navItem(isActive)}>
                    <CalendarIcon className={ICON} />
                    Closures and holidays
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.MEMBERS_MANAGE) ? (
                  <GuardedNavLink to={`${base}/staff`} className={({ isActive }) => navItem(isActive)}>
                    <UsersIcon className={ICON} />
                    Staff
                  </GuardedNavLink>
                ) : null}
                {can(membership.role, PERMISSIONS.AUDIT_VIEW) ? (
                  <GuardedNavLink to={`${base}/activity`} className={({ isActive }) => navItem(isActive)}>
                    <ActivityIcon className={ICON} />
                    Activity
                  </GuardedNavLink>
                ) : null}
              </NavGroup>
            ) : null}
          </nav>

          {/* The signed-in account: compact, with sign-out beside it. */}
          <div className="shrink-0 border-t border-line p-3">
            <div className="flex items-center gap-2.5 rounded-xl bg-canvas px-2.5 py-2">
              <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-600 text-sm font-semibold text-white">
                {initials(name)}
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-sm font-medium text-charcoal">{name}</span>
                <span className="block truncate text-xs text-slate-500">{ROLE_LABEL[membership.role]}</span>
              </span>
              <button
                type="button"
                aria-label="Sign out"
                title="Sign out"
                disabled={logout.isPending}
                aria-busy={logout.isPending || undefined}
                onClick={() =>
                  logout.mutate(undefined, {
                    onSettled: () => void navigate("/login", { replace: true }),
                    onError: () => toast.show("error", "Could not reach the server. You may still be signed in on the server."),
                  })
                }
                className="grid size-9 shrink-0 place-items-center rounded-full text-slate-500 transition-colors duration-150 hover:bg-white hover:text-red-700 hover:shadow-card disabled:opacity-55"
              >
                <LogoutIcon className="size-[1.15rem]" />
              </button>
            </div>
          </div>
        </aside>

        <header className="sticky top-0 z-20 border-b border-line bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/75">
          <div className="mx-auto flex min-h-14 max-w-6xl items-center gap-x-2 px-3 py-2 sm:gap-x-3 sm:px-6">
            <button
              type="button"
              aria-label="Open menu"
              aria-controls="app-sidebar"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(true)}
              className="grid size-10 shrink-0 place-items-center rounded-full text-charcoal transition-colors hover:bg-charcoal/5 lg:hidden"
            >
              <MenuIcon />
            </button>

            <MessSwitcher />

            <div className="ml-auto flex items-center gap-1.5">
              {/* A suspended mess refuses every request, so there is nothing to show. */}
              {membership.messStatus === "SUSPENDED" ? null : (
                <NotificationBell key={membership.messId} messId={membership.messId} centreHref={`/m/${membership.messId}/notifications`} />
              )}
            </div>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-5 outline-none sm:px-6 sm:py-6">
          {membership.messStatus === "PENDING" && !pathname.startsWith(`${base}/setup`) ? (
            <Alert tone="warning" title="This mess is waiting for approval" className="mb-5">
              Students can be added after approval.{" "}
              <Link to={`${base}/setup`} className="font-medium underline">
                Finish setup
              </Link>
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
      {membership.messStatus === "ACTIVE" ? <AssistantWidget key={membership.messId} scope={membership.messId} /> : null}
    </UnsavedChangesProvider>
  );
}

function NavGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      {label ? <p className="px-3 pb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-slate-400">{label}</p> : null}
      {children}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}
