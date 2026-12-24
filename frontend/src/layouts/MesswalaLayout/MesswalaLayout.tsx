import { useQueryClient } from "@tanstack/react-query";
import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { CloseIcon, LogoMark, LogoutIcon, MenuIcon } from "../../components/ui/icons";
import { Link } from "react-router";
import { PERMISSIONS } from "@aaharvatika/shared";
import { Menu } from "../../components/ui/Menu";
import { can } from "../../features/auth/permissions";
import { HeaderSearch } from "./HeaderSearch";
import { useToast } from "../../components/ui/Toast";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { AssistantWidget } from "../../features/assistant/AssistantWidget";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { useMess } from "../../routes/mess-context";
import { RouteFallback } from "../../routes/lazy-page";
import { UnsavedChangesProvider } from "../../routes/unsaved-changes";
import { I18nProvider, useT } from "../../i18n";
import { MessSwitcher } from "./MessSwitcher";
import { SectionTabs, SidebarNav } from "./SidebarNav";

/** The Messwala Panel frame, in the signed-in person's own language (from the server, never from another user). */
export function MesswalaLayout() {
  const me = useMe();
  return (
    <I18nProvider language={me.data?.language ?? "en"}>
      <MesswalaFrame />
    </I18nProvider>
  );
}

/** Which mess, where to go, who is signed in. */
function MesswalaFrame() {
  const t = useT();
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
  const name = me.data?.user.name ?? "";
  const signOut = () =>
    logout.mutate(undefined, {
      onSettled: () => void navigate("/login", { replace: true }),
      onError: () => toast.show("error", t("layout.signOutFailed")),
    });

  // Kitchen staff never use the Messwala Panel: an /m/… address for a kitchen membership goes to the kitchen.
  if (membership.role === "KITCHEN_STAFF") return <Navigate to="/kitchen/menu" replace />;

  return (
    // Main navigation asks before leaving a screen with unsaved edits (e.g. the template editor).
    <UnsavedChangesProvider>
      <a href="#main-content" className="sr-only rounded-full bg-white text-sm font-medium text-charcoal shadow-raised focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:px-5 focus:py-2.5">
        {t("layout.skipToContent")}
      </a>
      <div className="min-h-[calc(100vh-var(--demo-space,0px))] bg-cream lg:pl-[16.5rem]">
        {navOpen ? <div aria-hidden="true" className="fixed inset-0 z-30 animate-fade-in bg-charcoal/40 lg:hidden" onClick={() => setNavOpen(false)} /> : null}

        <aside
          id="app-sidebar"
          className={`fixed inset-y-0 left-0 z-40 flex w-[16.5rem] flex-col border-r border-[#efe6da] bg-white transition-transform duration-200 ease-out lg:visible lg:translate-x-0 ${
            navOpen ? "visible translate-x-0 shadow-dialog" : "invisible -translate-x-full"
          }`}
        >
          <div className="flex h-18 shrink-0 items-center gap-2.5 px-5">
            <LogoMark className="size-9.5" />
            <span className="font-display text-[1.3rem] font-semibold tracking-tight text-charcoal">Aaharvatika</span>
            <button type="button" aria-label={t("layout.closeMenu")} onClick={() => setNavOpen(false)} className="ml-auto grid size-9 place-items-center rounded-full text-slate-500 transition-colors hover:bg-charcoal/5 hover:text-charcoal lg:hidden">
              <CloseIcon />
            </button>
          </div>

          {/* Which mess is being managed: a card at the top of the sidebar. */}
          <div role="group" aria-label={t("layout.currentMess")} className="mx-3.5 mb-3 shrink-0 rounded-[1.125rem] border border-[#efe6da] bg-cream p-2">
            <MessSwitcher />
          </div>

          {/* Keyed by mess, so the items are re-evaluated for the mess (and role) being looked at. */}
          <SidebarNav key={membership.messId} role={membership.role} base={base} notifications={membership.messStatus !== "SUSPENDED"} />

          {/* The signed-in account: compact, with sign-out beside it. */}
          <div className="shrink-0 border-t border-[#efe6da] p-3">
            <div className="flex items-center gap-2.5 rounded-xl px-2.5 py-2">
              <Link to={`${base}/profile`} title={t("nav.profile")} aria-label={t("layout.profileFor", { name })} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg hover:opacity-80">
                <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-600 text-sm font-semibold text-white">
                  {initials(name)}
                </span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-sm font-medium text-charcoal">{name}</span>
                  <span className="block truncate text-xs text-slate-500">{t(`role.${membership.role}`)}</span>
                </span>
              </Link>
              <button
                type="button"
                aria-label={t("layout.signOut")}
                title={t("layout.signOut")}
                disabled={logout.isPending}
                aria-busy={logout.isPending || undefined}
                onClick={signOut}
                className="grid size-9 shrink-0 place-items-center rounded-full text-slate-500 transition-colors duration-150 hover:bg-white hover:text-red-700 hover:shadow-card disabled:opacity-55"
              >
                <LogoutIcon className="size-[1.15rem]" />
              </button>
            </div>
          </div>
        </aside>

        <header className="sticky top-0 z-20 border-b border-[#efe6da] bg-cream/85 backdrop-blur supports-[backdrop-filter]:bg-cream/75">
          <div className="mx-auto flex min-h-16 max-w-[77.5rem] items-center gap-x-2 px-3 py-2.5 sm:gap-x-3 sm:px-8">
            <button
              type="button"
              aria-label={t("layout.openMenu")}
              aria-controls="app-sidebar"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(true)}
              className="grid size-10 shrink-0 place-items-center rounded-full text-charcoal transition-colors hover:bg-charcoal/5 lg:hidden"
            >
              <MenuIcon />
            </button>

            <LogoMark className="size-8 lg:hidden" />
            {can(membership.role, PERMISSIONS.STUDENTS_VIEW) && membership.messStatus === "ACTIVE" ? <HeaderSearch base={base} /> : null}

            <div className="ml-auto flex items-center gap-1.5">
              {me.data?.demo ? <span className="rounded-full bg-warning-700 px-2.5 py-1 text-[0.6875rem] font-bold whitespace-nowrap text-white">{t("layout.demoBadge")}</span> : null}
              {/* A suspended mess refuses every request, so there is nothing to show. */}
              {membership.messStatus === "SUSPENDED" ? null : (
                <NotificationBell key={membership.messId} messId={membership.messId} centreHref={`/m/${membership.messId}/notifications`} />
              )}
              <Menu
                label={t("layout.accountMenuFor", { name: name || t("layout.you") })}
                items={[
                  { label: t("nav.profile"), onSelect: () => void navigate(`${base}/profile`) },
                  { label: logout.isPending ? t("layout.signingOut") : t("layout.signOut"), onSelect: signOut, disabled: logout.isPending, danger: true },
                ]}
              >
                <span aria-hidden="true" className="grid size-6 place-items-center rounded-full bg-brand-600 text-[0.6875rem] font-semibold text-white">
                  {initials(name)}
                </span>
              </Menu>
            </div>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto max-w-[77.5rem] px-4 py-6 outline-none sm:px-8 sm:py-7">
          <SectionTabs key={membership.messId} role={membership.role} base={base} notifications={membership.messStatus !== "SUSPENDED"} />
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

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}
