import type { Href } from "expo-router";
import { PERMISSIONS, type MembershipSummary } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import type { NavKey } from "../i18n";
import type { IconName } from "../ui/Icon";

type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface DrawerItem {
  key: string;
  label: string;
  /** The website's translation of the label, where it has one. */
  i18n?: NavKey;
  hint: string;
  icon: IconName;
  href: Href;
  /** The permission the screen needs; an item the role lacks is not shown. */
  permission?: Permission;
  /** Which address (as expo-router reports it, groups left out) belongs to this item. */
  matches: (path: string) => boolean;
}

export interface DrawerSection {
  title: string;
  i18n?: NavKey;
  items: DrawerItem[];
}

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Every place the Android app actually has. Nothing is listed that has no screen here (a dead link is worse than a
 * missing one); see docs/ANDROID_SCOPE.md for what is still to come.
 */
export const DRAWER_SECTIONS: DrawerSection[] = [
  {
    title: "Mess",
    items: [
      { key: "today", label: "Today", i18n: "nav.today", hint: "Meals, counts and alerts", icon: "today", href: "/today", permission: PERMISSIONS.MEALS_VIEW, matches: (p) => under(p, "/today") },
      { key: "notifications", label: "Notifications", i18n: "nav.notifications", hint: "Payments, shortages and alerts", icon: "info", href: "/notifications", matches: (p) => under(p, "/notifications") },
      { key: "students", label: "Students", i18n: "nav.students", hint: "Search and view students", icon: "students", href: "/students", permission: PERMISSIONS.STUDENTS_VIEW, matches: (p) => under(p, "/students") && !under(p, "/students/joining") },
      { key: "join", label: "Student joining", i18n: "nav.join", hint: "QR code and requests", icon: "students", href: "/students/joining", permission: PERMISSIONS.STUDENTS_MANAGE, matches: (p) => under(p, "/students/joining") },
      { key: "staff", label: "Staff", i18n: "nav.staff", hint: "Invite and manage your team", icon: "user", href: "/staff", permission: PERMISSIONS.MEMBERS_MANAGE, matches: (p) => under(p, "/staff") },
    ],
  },
  {
    title: "Kitchen & stock",
    items: [
      { key: "shortages", label: "Shortages", i18n: "nav.shortages", hint: "Kitchen reports, tell students", icon: "info", href: "/shortages", permission: PERMISSIONS.SHORTAGES_AUTHORIZE, matches: (p) => under(p, "/shortages") },
      { key: "meal-requests", label: "Meal requests", i18n: "nav.mealRequests", hint: "Approve changes students ask for", icon: "check", href: "/meal-requests", permission: PERMISSIONS.BILLING_MANAGE, matches: (p) => under(p, "/meal-requests") },
      { key: "closures", label: "Closures and holidays", i18n: "nav.closures", hint: "Close a day, meal or weekday", icon: "calendar", href: "/closures", permission: PERMISSIONS.MENUS_MANAGE, matches: (p) => under(p, "/closures") },
      { key: "collections", label: "Meal collections", i18n: "nav.collections", hint: "Who collected, void mistakes", icon: "check", href: "/collections", permission: PERMISSIONS.MEALS_VIEW, matches: (p) => under(p, "/collections") },
      { key: "guests", label: "Guests", hint: "Walk-ins, guest bills and prices", icon: "user", href: "/guests", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/guests") },
      { key: "menu", label: "Published menu", i18n: "nav.publishedMenu", hint: "What students see now", icon: "calendar", href: "/menu", permission: PERMISSIONS.MENUS_VIEW, matches: (p) => under(p, "/menu") },
      { key: "deliveries", label: "Deliveries", i18n: "nav.delivery", hint: "Trips, partners and live position", icon: "today", href: "/deliveries", permission: PERMISSIONS.DELIVERY_MANAGE, matches: (p) => under(p, "/deliveries") },
      { key: "attendance", label: "Staff attendance", i18n: "nav.attendance", hint: "Mark and correct kitchen staff", icon: "user", href: "/attendance", permission: PERMISSIONS.ATTENDANCE_MANAGE, matches: (p) => under(p, "/attendance") },
      { key: "inventory", label: "Inventory", i18n: "nav.inventory", hint: "Stock, purchases and expiry", icon: "calendar", href: "/inventory", permission: PERMISSIONS.INVENTORY_MANAGE, matches: (p) => under(p, "/inventory") },
    ],
  },
  {
    title: "Billing & payments",
    items: [
      { key: "billing", label: "Billing & payments", i18n: "nav.billingOverview", hint: "Balances and recording payments", icon: "billing", href: "/billing", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => p === "/billing" || under(p, "/billing/account") },
      { key: "plans", label: "Plans & items", i18n: "nav.plansItems", hint: "What students pay for", icon: "billing", href: "/billing/plans", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/plans") || under(p, "/billing/plan") || under(p, "/billing/items") },
      { key: "subscriptions", label: "Subscriptions", i18n: "nav.subscriptions", hint: "Who is on which plan", icon: "billing", href: "/billing/subscriptions", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/subscriptions") },
      { key: "adjustments", label: "Meal adjustments", i18n: "nav.mealAdjustments", hint: "Skips, extras and guests", icon: "billing", href: "/billing/adjustments", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/adjustments") },
      { key: "policy", label: "Billing policy", i18n: "nav.billingPolicy", hint: "Credits and cutoffs", icon: "billing", href: "/billing/policy", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/policy") },
      { key: "platform-fee", label: "Aaharvatika fee", i18n: "nav.platformBilling", hint: "What the mess pays", icon: "billing", href: "/billing/aaharvatika-fee", permission: PERMISSIONS.PLATFORM_BILLING_MANAGE, matches: (p) => under(p, "/billing/aaharvatika-fee") },
      { key: "fees", label: "Fee reminders", i18n: "nav.pendingFees", hint: "Who owes, remind them", icon: "billing", href: "/fees", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/fees") },
      { key: "expenses", label: "Expenses", i18n: "nav.expenses", hint: "What the mess spends", icon: "billing", href: "/expenses", permission: PERMISSIONS.EXPENSES_MANAGE, matches: (p) => under(p, "/expenses") },
      { key: "months", label: "Billing months", i18n: "nav.billingCycles", hint: "Months and statements", icon: "calendar", href: "/billing/cycles", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/cycles") || under(p, "/billing/statement") },
    ],
  },
  {
    title: "Messages",
    items: [
      { key: "notify", label: "Notify students", i18n: "nav.announcements", hint: "Send a WhatsApp announcement", icon: "info", href: "/notify", permission: PERMISSIONS.SHORTAGES_AUTHORIZE, matches: (p) => under(p, "/notify") },
      { key: "inbox", label: "Inbox", i18n: "nav.messages", hint: "Read and reply to students", icon: "info", href: "/inbox", permission: PERMISSIONS.STUDENTS_VIEW, matches: (p) => under(p, "/inbox") },
      { key: "whatsapp", label: "WhatsApp", i18n: "nav.whatsapp", hint: "Mess number and your assistant", icon: "info", href: "/whatsapp", permission: PERMISSIONS.STUDENTS_MANAGE, matches: (p) => under(p, "/whatsapp") },
    ],
  },
  {
    title: "Reports",
    i18n: "nav.reportsAnalytics",
    items: [
      { key: "reports", label: "Monthly report", i18n: "nav.monthlyReport", hint: "Bill and collection", icon: "billing", href: "/reports", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/reports") },
      { key: "analytics", label: "Analytics", i18n: "nav.analytics", hint: "Money, meals and students", icon: "today", href: "/analytics", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/analytics") },
      { key: "activity", label: "Activity log", i18n: "nav.activityLog", hint: "Who did what", icon: "calendar", href: "/activity", permission: PERMISSIONS.AUDIT_VIEW, matches: (p) => under(p, "/activity") },
    ],
  },
  {
    title: "Account",
    items: [
      { key: "assistant", label: "Assistant", hint: "Ask how to do something", icon: "info", href: "/assistant", matches: (p) => under(p, "/assistant") },
      { key: "account", label: "Account & mess details", hint: "Your profile and the current mess", icon: "user", href: "/more/account", matches: (p) => under(p, "/more/account") },
      { key: "about", label: "About this app", hint: "Version and connection", icon: "info", href: "/more/about", matches: (p) => under(p, "/more/about") },
    ],
  },
];

/** The sections a role may see: an item whose permission the role lacks is dropped, and so is a section left empty. */
export function visibleSections(role: MembershipSummary["role"]): DrawerSection[] {
  return DRAWER_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || can(role, i.permission)) })).filter((s) => s.items.length > 0);
}

/** The key of the item that owns this address, or null (for example the More tab's own page). */
export function activeKey(path: string): string | null {
  for (const s of DRAWER_SECTIONS) for (const i of s.items) if (i.matches(path)) return i.key;
  return null;
}
