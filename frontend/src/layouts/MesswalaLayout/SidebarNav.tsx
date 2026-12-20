import { PERMISSIONS, type MessRole } from "@aaharvatika/shared";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import {
  ActivityIcon,
  BellIcon,
  BookIcon,
  BoxIcon,
  CalendarIcon,
  ChartIcon,
  ChatIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  HomeIcon,
  LayersIcon,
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
import { can } from "../../features/auth/permissions";
import { GuardedNavLink } from "../../routes/unsaved-changes";

/** The navigation item style: quiet text, a soft terracotta tint when active. */
export const NAV_ACTIVE = "bg-brand-50 font-semibold text-brand-700 [&>svg]:text-brand-600";
const ICON = "size-[1.15rem] shrink-0";
const navItem = (active: boolean) =>
  `flex min-h-9 items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-150 ${
    active ? NAV_ACTIVE : "font-medium text-slate-600 hover:bg-charcoal/[0.04] hover:text-charcoal [&>svg]:text-slate-400 hover:[&>svg]:text-slate-600"
  }`;

interface Item {
  /** Path under the mess, e.g. "billing/accounts". */
  path: string;
  label: string;
  icon: (p: { className?: string }) => ReactNode;
  show: boolean;
  /** Active only on exactly this path (not on the pages below it). */
  end?: boolean;
  /** Other pages (relative to the mess) that belong to this item. */
  also?: (page: string) => boolean;
}

const under = (page: string, path: string) => page === path || page.startsWith(`${path}/`);
const isActive = (item: Item, page: string) => (item.end ? page === item.path : under(page, item.path)) || (item.also?.(page) ?? false);

type Section = { title: string; items: Item[] };

function sections(role: MessRole, notifications: boolean): Section[] {
  const meals = can(role, PERMISSIONS.MEALS_VIEW);
  const students = can(role, PERMISSIONS.STUDENTS_VIEW);
  const menus = can(role, PERMISSIONS.MENUS_MANAGE);
  const billing = can(role, PERMISSIONS.BILLING_VIEW);
  const inventory = can(role, PERMISSIONS.INVENTORY_MANAGE);
  const all: Section[] = [
    {
      title: "Overview",
      items: [
        { path: "today", label: "Today", icon: HomeIcon, show: meals },
        { path: "analytics", label: "Analytics", icon: ChartIcon, show: billing },
        { path: "reports", label: "Monthly report", icon: ReceiptIcon, show: billing },
      ],
    },
    {
      title: "Mess management",
      items: [
        { path: "students", label: "Students", icon: UsersIcon, show: students },
        { path: "join", label: "Student joining", icon: UsersIcon, show: can(role, PERMISSIONS.STUDENTS_MANAGE) },
        { path: "whatsapp", label: "WhatsApp", icon: ChatIcon, show: students },
        { path: "staff", label: "Staff", icon: UsersIcon, show: can(role, PERMISSIONS.MEMBERS_MANAGE) },
        { path: "attendance", label: "Attendance", icon: CheckCircleIcon, show: can(role, PERMISSIONS.ATTENDANCE_MANAGE) },
        { path: "activity", label: "Activity", icon: ActivityIcon, show: can(role, PERMISSIONS.AUDIT_VIEW) },
      ],
    },
    {
      title: "Meals",
      items: [
        // "Menus" covers the calendar, day, publishing and history pages, but not the templates (they have their own link).
        { path: "menus", label: "Menus", icon: CalendarIcon, show: menus, end: true, also: (p) => p.startsWith("menus/") && !under(p, "menus/templates") },
        { path: "menu", label: "Published menu", icon: BookIcon, show: menus },
        { path: "menus/templates", label: "Menu templates", icon: LayersIcon, show: menus },
        { path: "closures", label: "Closures and holidays", icon: CalendarIcon, show: menus },
        { path: "collections", label: "Meal collections", icon: CheckCircleIcon, show: meals },
        { path: "shortages", label: "Shortages", icon: WarningIcon, show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
        { path: "announcements", label: "Notify students", icon: BellIcon, show: can(role, PERMISSIONS.SHORTAGES_AUTHORIZE) },
        { path: "meal-requests", label: "Meal requests", icon: BellIcon, show: can(role, PERMISSIONS.BILLING_MANAGE) },
      ],
    },
    {
      title: "Finance",
      items: [
        { path: "billing", label: "Billing overview", icon: WalletIcon, show: billing, end: true },
        { path: "billing/accounts", label: "Student accounts", icon: UsersIcon, show: billing },
        { path: "billing/subscriptions", label: "Subscriptions", icon: CalendarIcon, show: billing },
        { path: "billing/adjustments", label: "Meal adjustments", icon: SlidersIcon, show: billing },
        { path: "billing/cycles", label: "Billing cycles", icon: RefreshIcon, show: billing, also: (p) => under(p, "billing/statements") },
        { path: "billing/plans", label: "Plans & items", icon: TagIcon, show: billing, also: (p) => under(p, "billing/items") },
        { path: "billing/policy", label: "Billing policy", icon: ShieldIcon, show: billing },
        { path: "expenses", label: "Expenses", icon: ReceiptIcon, show: can(role, PERMISSIONS.EXPENSES_MANAGE) },
      ],
    },
    {
      title: "Resources",
      items: [
        { path: "inventory", label: "Inventory", icon: BoxIcon, show: inventory },
        { path: "notifications", label: "Notifications", icon: BellIcon, show: notifications },
        { path: "setup", label: "Mess setup", icon: SettingsIcon, show: menus },
        { path: "profile", label: "Profile & Settings", icon: SlidersIcon, show: true },
      ],
    },
  ];
  return all
    .map((s) => ({ ...s, items: s.items.filter((i) => i.show) }))
    .filter((s) => s.items.length > 0);
}

/** The Messwala Panel's navigation as collapsible sections; the section of the current page opens itself. */
export function SidebarNav({ role, base, notifications }: { role: MessRole; base: string; notifications: boolean }) {
  const { pathname } = useLocation();
  const page = pathname.slice(base.length + 1);
  const list = sections(role, notifications);
  const current = list.find((s) => s.items.some((i) => isActive(i, page)))?.title;
  // One section open at a time, so the sidebar stays short. It survives navigation (the layout stays mounted).
  const [open, setOpen] = useState(current);
  const id = useId();

  // Arriving on a page opens its section (also after it was closed by hand).
  useEffect(() => {
    if (current) setOpen(current);
  }, [current, pathname]);

  return (
    <nav aria-label="Main" className="flex-1 space-y-1 overflow-y-auto px-3 pb-4 pt-2">
      {list.map((section, n) => {
        const expanded = open === section.title;
        return (
          <div key={section.title}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={`${id}-${n}`}
              onClick={() => setOpen(expanded ? undefined : section.title)}
              className={`flex min-h-9 w-full items-center justify-between rounded-xl px-3 text-[0.6875rem] font-medium uppercase tracking-wider transition-colors hover:bg-charcoal/[0.04] hover:text-charcoal ${
                section.title === current ? "text-brand-700" : "text-slate-500"
              }`}
            >
              {section.title}
              <ChevronDownIcon className={`size-4 shrink-0 transition-transform duration-150 ${expanded ? "" : "-rotate-90"}`} />
            </button>
            <div id={`${id}-${n}`} hidden={!expanded} className="space-y-0.5 pb-2">
              {section.items.map((item) => (
                <GuardedNavLink key={item.path} to={`${base}/${item.path}`} end={item.end ?? false} className={({ isActive: exact }) => navItem(exact || isActive(item, page))}>
                  <item.icon className={ICON} />
                  {item.label}
                </GuardedNavLink>
              ))}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
