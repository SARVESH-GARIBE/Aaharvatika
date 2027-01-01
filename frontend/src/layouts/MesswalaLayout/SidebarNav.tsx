import { PERMISSIONS, type MessRole } from "@aaharvatika/shared";
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import {
  ActivityIcon,
  BoxIcon,
  CalendarIcon,
  ChartIcon,
  ChatIcon,
  CheckCircleIcon,
  HomeIcon,
  ReceiptIcon,
  SettingsIcon,
  TruckIcon,
  UsersIcon,
  WalletIcon,
} from "../../components/ui/icons";
import { can } from "../../features/auth/permissions";
import { isDemo } from "../../features/demo/demo-mode";
import { useT, type MessageKey } from "../../i18n";
import { GuardedLink, GuardedNavLink } from "../../routes/unsaved-changes";

/**
 * The Messwala Panel's navigation: a short list of GROUPS in the sidebar (main ones, then "More"). A group with more
 * than one page shows its pages as TABS above the page (SectionTabs), so the sidebar stays short and nothing is
 * hidden in a folded section.
 */
interface Tab {
  /** Path under the mess, e.g. "billing/accounts". */
  path: string;
  /** The translation key of the name. */
  label: MessageKey;
  show: boolean;
  /** Active only on exactly this path (not on the pages below it). */
  end?: boolean;
  /** Other pages (relative to the mess) that belong to this tab. */
  also?: (page: string) => boolean;
}

interface Group {
  label: MessageKey;
  icon: (p: { className?: string }) => ReactNode;
  more?: boolean;
  tabs: Tab[];
}

const under = (page: string, path: string) => page === path || page.startsWith(`${path}/`);
const tabActive = (tab: Tab, page: string) => (tab.end ? page === tab.path : under(page, tab.path)) || (tab.also?.(page) ?? false);

function groups(role: MessRole, notifications: boolean): Group[] {
  const meals = can(role, PERMISSIONS.MEALS_VIEW);
  const students = can(role, PERMISSIONS.STUDENTS_VIEW);
  const menus = can(role, PERMISSIONS.MENUS_MANAGE);
  const billing = can(role, PERMISSIONS.BILLING_VIEW);
  const inventory = can(role, PERMISSIONS.INVENTORY_MANAGE);
  const all: Group[] = [
    { label: "nav.today", icon: HomeIcon, tabs: [{ path: "today", label: "nav.today", show: meals }] },
    {
      label: "nav.students",
      icon: UsersIcon,
      tabs: [
        { path: "students", label: "nav.students", show: students },
        { path: "join", label: "nav.join", show: can(role, PERMISSIONS.STUDENTS_MANAGE) },
        { path: "kitchen-qr", label: "nav.kitchenQr", show: can(role, PERMISSIONS.STUDENTS_MANAGE) },
      ],
    },
    {
      label: "nav.menus",
      icon: CalendarIcon,
      tabs: [
        // The calendar covers the day, publishing, sharing and history pages, but not the templates (their own tab).
        { path: "menus", label: "nav.menuCalendar", show: menus, end: true, also: (p) => p.startsWith("menus/") && !under(p, "menus/templates") },
        { path: "menu", label: "nav.publishedMenu", show: menus },
        { path: "menus/templates", label: "nav.menuTemplates", show: menus },
        { path: "closures", label: "nav.closures", show: menus },
      ],
    },
    {
      label: "nav.collections",
      icon: CheckCircleIcon,
      tabs: [
        { path: "collections", label: "nav.collections", show: meals },
        { path: "announcements", label: "nav.announcements", show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
        { path: "meal-requests", label: "nav.mealRequests", show: can(role, PERMISSIONS.BILLING_MANAGE) },
      ],
    },
    {
      label: "nav.billing",
      icon: WalletIcon,
      tabs: [
        { path: "billing", label: "nav.billingOverview", show: billing, end: true },
        { path: "fees", label: "nav.pendingFees", show: billing },
        { path: "billing/accounts", label: "nav.studentAccounts", show: billing },
        { path: "billing/subscriptions", label: "nav.subscriptions", show: billing },
        { path: "billing/adjustments", label: "nav.mealAdjustments", show: billing },
        { path: "billing/cycles", label: "nav.billingCycles", show: billing, also: (p) => under(p, "billing/statements") },
        { path: "billing/plans", label: "nav.plansItems", show: billing, also: (p) => under(p, "billing/items") },
        { path: "billing/policy", label: "nav.billingPolicy", show: billing },
        { path: "billing/platform", label: "nav.platformBilling", show: can(role, PERMISSIONS.PLATFORM_BILLING_MANAGE) },
      ],
    },
    { label: "nav.expenses", icon: ReceiptIcon, tabs: [{ path: "expenses", label: "nav.expenses", show: can(role, PERMISSIONS.EXPENSES_MANAGE) }] },
    {
      label: "nav.inventory",
      icon: BoxIcon,
      tabs: [
        { path: "inventory", label: "nav.inventory", show: inventory },
        { path: "shortages", label: "nav.shortages", show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
      ],
    },
    // Planning runs and following them live; the partner's phone app is separate. Not part of the demo (it has no server).
    { label: "nav.delivery", icon: TruckIcon, tabs: [{ path: "delivery", label: "nav.delivery", show: can(role, PERMISSIONS.DELIVERY_MANAGE) && !isDemo() }] },
    { label: "nav.whatsapp", icon: ChatIcon, more: true, tabs: [
      { path: "whatsapp", label: "nav.whatsapp", show: students, end: true },
      { path: "whatsapp/inbox", label: "nav.messages", show: students },
    ] },
    {
      label: "nav.staffAttendance",
      icon: UsersIcon,
      more: true,
      tabs: [
        { path: "staff", label: "nav.staff", show: can(role, PERMISSIONS.MEMBERS_MANAGE) },
        { path: "attendance", label: "nav.attendance", show: can(role, PERMISSIONS.ATTENDANCE_MANAGE) },
      ],
    },
    {
      label: "nav.reportsAnalytics",
      icon: ChartIcon,
      more: true,
      tabs: [
        { path: "analytics", label: "nav.analytics", show: billing },
        { path: "reports", label: "nav.monthlyReport", show: billing },
      ],
    },
    { label: "nav.activityLog", icon: ActivityIcon, more: true, tabs: [{ path: "activity", label: "nav.activityLog", show: can(role, PERMISSIONS.AUDIT_VIEW) }] },
    {
      label: "nav.settings",
      icon: SettingsIcon,
      more: true,
      tabs: [
        { path: "setup", label: "nav.messSetup", show: menus },
        { path: "profile", label: "nav.profile", show: true },
        { path: "notifications", label: "nav.notifications", show: notifications },
      ],
    },
  ];
  return all.map((g) => ({ ...g, tabs: g.tabs.filter((t) => t.show) })).filter((g) => g.tabs.length > 0);
}

/** The page under the mess, e.g. "billing/accounts" for /m/<id>/billing/accounts. */
function usePage(base: string): string {
  const { pathname } = useLocation();
  return pathname.slice(base.length + 1);
}

/** The main sidebar item style: quiet text; the current group is a filled terracotta pill. */
const groupClass = (active: boolean) =>
  `flex min-h-10.5 items-center gap-3 rounded-[0.875rem] px-3.5 text-sm transition-colors duration-150 ${
    active
      ? "bg-brand-600 font-semibold text-white shadow-[0_10px_20px_-14px_var(--color-brand-600)] [&>svg]:text-white"
      : "font-medium text-stone-700 hover:bg-cream hover:text-charcoal [&>svg]:text-stone-500 hover:[&>svg]:text-stone-700"
  }`;

export function SidebarNav({ role, base, notifications }: { role: MessRole; base: string; notifications: boolean }) {
  const t = useT();
  const page = usePage(base);
  const list = groups(role, notifications);
  const item = (g: Group) => {
    const active = g.tabs.some((t) => tabActive(t, page));
    return (
      <GuardedLink key={g.label} to={`${base}/${g.tabs[0]!.path}`} current={active} className={groupClass(active)}>
        <g.icon className="size-[1.2rem] shrink-0" />
        {t(g.label)}
      </GuardedLink>
    );
  };
  const main = list.filter((g) => !g.more);
  const more = list.filter((g) => g.more);
  return (
    <nav aria-label={t("nav.main")} className="flex-1 space-y-0.5 overflow-y-auto px-3.5 pt-1 pb-4">
      {main.map(item)}
      {more.length > 0 ? <p className="px-3.5 pt-4 pb-1 text-[0.6875rem] font-semibold tracking-wider text-stone-500 uppercase">{t("nav.more")}</p> : null}
      {more.map(item)}
    </nav>
  );
}

/** The pages of the current group, as pill tabs above the page; nothing for a group with one page. */
export function SectionTabs({ role, base, notifications }: { role: MessRole; base: string; notifications: boolean }) {
  const t = useT();
  const page = usePage(base);
  const group = groups(role, notifications).find((g) => g.tabs.some((t) => tabActive(t, page)));
  if (!group || group.tabs.length < 2) return null;
  return (
    <nav aria-label={t(group.label)} className="-mx-1 mb-5 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {group.tabs.map((tab) => (
        <GuardedNavLink
          key={tab.path}
          to={`${base}/${tab.path}`}
          end={tab.end ?? false}
          className={({ isActive }) =>
            `inline-flex min-h-9 shrink-0 items-center rounded-full px-4 text-sm whitespace-nowrap transition-colors duration-150 ${
              isActive || tabActive(tab, page)
                ? "bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-200 ring-inset"
                : "font-medium text-stone-600 hover:bg-white hover:text-charcoal"
            }`
          }
        >
          {t(tab.label)}
        </GuardedNavLink>
      ))}
    </nav>
  );
}

/** Kept for other screens that style their own navigation like the sidebar's current item. */
export const NAV_ACTIVE = "bg-brand-50 font-semibold text-brand-700 [&>svg]:text-brand-600";
