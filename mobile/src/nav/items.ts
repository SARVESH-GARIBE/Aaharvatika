import type { Href } from "expo-router";
import { PERMISSIONS, type MembershipSummary } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import type { IconName } from "../ui/Icon";

type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface DrawerItem {
  key: string;
  label: string;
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
  items: DrawerItem[];
}

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Every place the Android app actually has. Nothing is listed that has no screen here: Attendance, Menu, Expenses,
 * Inventory, Staff, Analytics and the WhatsApp assistant are website features (they would be dead links on the phone).
 */
export const DRAWER_SECTIONS: DrawerSection[] = [
  {
    title: "Mess",
    items: [
      { key: "today", label: "Today", hint: "Meals, counts and alerts", icon: "today", href: "/today", permission: PERMISSIONS.MEALS_VIEW, matches: (p) => under(p, "/today") },
      { key: "students", label: "Students", hint: "Search and view students", icon: "students", href: "/students", permission: PERMISSIONS.STUDENTS_VIEW, matches: (p) => under(p, "/students") },
    ],
  },
  {
    title: "Billing & payments",
    items: [
      { key: "billing", label: "Billing & payments", hint: "Balances and recording payments", icon: "billing", href: "/billing", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => p === "/billing" || under(p, "/billing/account") },
      { key: "months", label: "Billing months", hint: "Months and statements", icon: "calendar", href: "/billing/cycles", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/billing/cycles") || under(p, "/billing/statement") },
    ],
  },
  {
    title: "Account",
    items: [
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
