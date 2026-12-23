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
  UsersIcon,
  WalletIcon,
} from "../../components/ui/icons";
import { can } from "../../features/auth/permissions";
import { GuardedLink, GuardedNavLink } from "../../routes/unsaved-changes";

/**
 * The Messwala Panel's navigation: a short list of GROUPS in the sidebar (main ones, then "More"). A group with more
 * than one page shows its pages as TABS above the page (SectionTabs), so the sidebar stays short and nothing is
 * hidden in a folded section.
 */
interface Tab {
  /** Path under the mess, e.g. "billing/accounts". */
  path: string;
  label: string;
  show: boolean;
  /** Active only on exactly this path (not on the pages below it). */
  end?: boolean;
  /** Other pages (relative to the mess) that belong to this tab. */
  also?: (page: string) => boolean;
}

interface Group {
  label: string;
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
    { label: "Today", icon: HomeIcon, tabs: [{ path: "today", label: "Today", show: meals }] },
    {
      label: "Students",
      icon: UsersIcon,
      tabs: [
        { path: "students", label: "Students", show: students },
        { path: "join", label: "Student joining", show: can(role, PERMISSIONS.STUDENTS_MANAGE) },
      ],
    },
    {
      label: "Menus",
      icon: CalendarIcon,
      tabs: [
        // The calendar covers the day, publishing, sharing and history pages, but not the templates (their own tab).
        { path: "menus", label: "Menu calendar", show: menus, end: true, also: (p) => p.startsWith("menus/") && !under(p, "menus/templates") },
        { path: "menu", label: "Published menu", show: menus },
        { path: "menus/templates", label: "Menu templates", show: menus },
        { path: "closures", label: "Closures and holidays", show: menus },
      ],
    },
    {
      label: "Meal collections",
      icon: CheckCircleIcon,
      tabs: [
        { path: "collections", label: "Meal collections", show: meals },
        { path: "announcements", label: "Notify students", show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
        { path: "meal-requests", label: "Meal requests", show: can(role, PERMISSIONS.BILLING_MANAGE) },
      ],
    },
    {
      label: "Billing",
      icon: WalletIcon,
      tabs: [
        { path: "billing", label: "Billing overview", show: billing, end: true },
        { path: "billing/accounts", label: "Student accounts", show: billing },
        { path: "billing/subscriptions", label: "Subscriptions", show: billing },
        { path: "billing/adjustments", label: "Meal adjustments", show: billing },
        { path: "billing/cycles", label: "Billing cycles", show: billing, also: (p) => under(p, "billing/statements") },
        { path: "billing/plans", label: "Plans & items", show: billing, also: (p) => under(p, "billing/items") },
        { path: "billing/policy", label: "Billing policy", show: billing },
      ],
    },
    { label: "Expenses", icon: ReceiptIcon, tabs: [{ path: "expenses", label: "Expenses", show: can(role, PERMISSIONS.EXPENSES_MANAGE) }] },
    {
      label: "Inventory",
      icon: BoxIcon,
      tabs: [
        { path: "inventory", label: "Inventory", show: inventory },
        { path: "shortages", label: "Shortages", show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
      ],
    },
    { label: "WhatsApp", icon: ChatIcon, more: true, tabs: [{ path: "whatsapp", label: "WhatsApp", show: students }] },
    {
      label: "Staff & attendance",
      icon: UsersIcon,
      more: true,
      tabs: [
        { path: "staff", label: "Staff", show: can(role, PERMISSIONS.MEMBERS_MANAGE) },
        { path: "attendance", label: "Attendance", show: can(role, PERMISSIONS.ATTENDANCE_MANAGE) },
      ],
    },
    {
      label: "Reports & analytics",
      icon: ChartIcon,
      more: true,
      tabs: [
        { path: "analytics", label: "Analytics", show: billing },
        { path: "reports", label: "Monthly report", show: billing },
      ],
    },
    { label: "Activity log", icon: ActivityIcon, more: true, tabs: [{ path: "activity", label: "Activity log", show: can(role, PERMISSIONS.AUDIT_VIEW) }] },
    {
      label: "Settings",
      icon: SettingsIcon,
      more: true,
      tabs: [
        { path: "setup", label: "Mess setup", show: menus },
        { path: "profile", label: "Profile & Settings", show: true },
        { path: "notifications", label: "Notifications", show: notifications },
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
  const page = usePage(base);
  const list = groups(role, notifications);
  const item = (g: Group) => {
    const active = g.tabs.some((t) => tabActive(t, page));
    return (
      <GuardedLink key={g.label} to={`${base}/${g.tabs[0]!.path}`} current={active} className={groupClass(active)}>
        <g.icon className="size-[1.2rem] shrink-0" />
        {g.label}
      </GuardedLink>
    );
  };
  const main = list.filter((g) => !g.more);
  const more = list.filter((g) => g.more);
  return (
    <nav aria-label="Main" className="flex-1 space-y-0.5 overflow-y-auto px-3.5 pt-1 pb-4">
      {main.map(item)}
      {more.length > 0 ? <p className="px-3.5 pt-4 pb-1 text-[0.6875rem] font-semibold tracking-wider text-stone-500 uppercase">More</p> : null}
      {more.map(item)}
    </nav>
  );
}

/** The pages of the current group, as pill tabs above the page; nothing for a group with one page. */
export function SectionTabs({ role, base, notifications }: { role: MessRole; base: string; notifications: boolean }) {
  const page = usePage(base);
  const group = groups(role, notifications).find((g) => g.tabs.some((t) => tabActive(t, page)));
  if (!group || group.tabs.length < 2) return null;
  return (
    <nav aria-label={group.label} className="-mx-1 mb-5 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {group.tabs.map((t) => (
        <GuardedNavLink
          key={t.path}
          to={`${base}/${t.path}`}
          end={t.end ?? false}
          className={({ isActive }) =>
            `inline-flex min-h-9 shrink-0 items-center rounded-full px-4 text-sm whitespace-nowrap transition-colors duration-150 ${
              isActive || tabActive(t, page)
                ? "bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-200 ring-inset"
                : "font-medium text-stone-600 hover:bg-white hover:text-charcoal"
            }`
          }
        >
          {t.label}
        </GuardedNavLink>
      ))}
    </nav>
  );
}

/** Kept for other screens that style their own navigation like the sidebar's current item. */
export const NAV_ACTIVE = "bg-brand-50 font-semibold text-brand-700 [&>svg]:text-brand-600";
