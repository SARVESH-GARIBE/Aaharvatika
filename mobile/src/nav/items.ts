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
 * Every place the Android app actually has. Nothing is listed that has no screen here (a dead link is worse than a
 * missing one); see docs/ANDROID_SCOPE.md for what is still to come.
 */
export const DRAWER_SECTIONS: DrawerSection[] = [
  {
    title: "Mess",
    items: [
      { key: "today", label: "Today", hint: "Meals, counts and alerts", icon: "today", href: "/today", permission: PERMISSIONS.MEALS_VIEW, matches: (p) => under(p, "/today") },
      { key: "notifications", label: "Notifications", hint: "Updates for your mess", icon: "info", href: "/notifications", matches: (p) => under(p, "/notifications") },
      { key: "students", label: "Students", hint: "Search and view students", icon: "students", href: "/students", permission: PERMISSIONS.STUDENTS_VIEW, matches: (p) => under(p, "/students") },
    ],
  },
  {
    title: "Kitchen & stock",
    items: [
      { key: "shortages", label: "Shortages", hint: "Kitchen reports, tell students", icon: "info", href: "/shortages", permission: PERMISSIONS.SHORTAGES_AUTHORIZE, matches: (p) => under(p, "/shortages") },
      { key: "collections", label: "Meal collections", hint: "Who collected, void mistakes", icon: "check", href: "/collections", permission: PERMISSIONS.MEALS_VIEW, matches: (p) => under(p, "/collections") },
      { key: "kitchen-qr", label: "Kitchen QR", hint: "One QR for students; send it to the kitchen", icon: "check", href: "/kitchen-qr", permission: PERMISSIONS.STUDENTS_VIEW, matches: (p) => under(p, "/kitchen-qr") },
      { key: "guests", label: "Guests", hint: "Walk-ins, guest bills and prices", icon: "user", href: "/guests", permission: PERMISSIONS.BILLING_VIEW, matches: (p) => under(p, "/guests") },
      { key: "menu", label: "Published menu", hint: "What students see now", icon: "calendar", href: "/menu", permission: PERMISSIONS.MENUS_VIEW, matches: (p) => under(p, "/menu") },
      { key: "deliveries", label: "Deliveries", hint: "Trips, partners and live position", icon: "today", href: "/deliveries", permission: PERMISSIONS.DELIVERY_MANAGE, matches: (p) => under(p, "/deliveries") },
      { key: "attendance", label: "Staff attendance", hint: "Mark and correct kitchen staff", icon: "user", href: "/attendance", permission: PERMISSIONS.ATTENDANCE_MANAGE, matches: (p) => under(p, "/attendance") },
      { key: "expenses", label: "Expenses", hint: "Receipts, bills and totals", icon: "billing", href: "/expenses", permission: PERMISSIONS.EXPENSES_MANAGE, matches: (p) => under(p, "/expenses") },
      { key: "inventory", label: "Inventory", hint: "Stock, purchases and expiry", icon: "calendar", href: "/inventory", permission: PERMISSIONS.INVENTORY_MANAGE, matches: (p) => under(p, "/inventory") },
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
    title: "Messages",
    items: [
      { key: "whatsapp", label: "WhatsApp", hint: "Mess number and your assistant", icon: "info", href: "/whatsapp", permission: PERMISSIONS.STUDENTS_MANAGE, matches: (p) => under(p, "/whatsapp") },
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
