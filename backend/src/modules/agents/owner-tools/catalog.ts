import type { ModelTool } from "../../assistant/gemini.client.js";
import type { AgentTool } from "../tool-gate.js";

/**
 * How the messwala's tools are offered to the model. Sending every tool with every message would be slow, costly and less
 * accurate, so the first question carries the everyday tools (CORE) and one opener per area; when the model picks an
 * opener it is asked once more with that area's tools only.
 *
 * A new feature needs its tool registered here; tests/unit/owner-catalog.test.ts fails when one is missing.
 */
export const OWNER_AREAS = {
  students: {
    description: "Students: list, details, add, rename, deactivate, reactivate, wrong number, joining requests, one student's meals or payments, the wall QR code of the student page, food feedback.",
    tools: ["student_list", "student_details", "add_student", "rename_student", "deactivate_student", "reactivate_student", "mark_wrong_number", "join_requests", "decide_join_request", "find_student", "student_meals", "student_payments", "joining_link", "student_page_link", "meal_feedback"],
  },
  plans: {
    description: "Meal plans and subscriptions: plan list, who is on which plan, renewals, assign, change or end a student's plan.",
    tools: ["plan_list", "subscription_list", "renewals", "assign_plan", "change_plan", "end_plan"],
  },
  billing: {
    description: "Student money: dues, payments received, record a payment, fee reminders, billing months, revenue, the AaharVatika invoice.",
    tools: ["pending_dues", "dues_list", "recent_payments", "record_payment", "student_payments", "billing_months", "send_fee_reminders", "revenue", "platform_invoice"],
  },
  menu: {
    description: "Menus and meal service: menu of any day, set, publish or withdraw a menu, meal names and timings, closing a meal or day, holidays, weekly off, student meal requests, skipping a student's meal.",
    tools: ["mess_menu", "menu_for_days", "set_menu", "remove_menu", "publish_menus", "withdraw_menus", "menu_link", "close_meal", "close_day", "reopen_closed_day", "add_weekly_off", "end_weekly_off", "set_meal_timing", "add_meal_type", "rename_meal_type", "archive_meal_type", "meal_requests", "decide_meal_request", "skip_student_meal", "mess_settings"],
  },
  collection: {
    description: "Meal attendance of students: who collected or has not collected a meal, counts, cancel a wrong collection.",
    tools: ["today_summary", "meals_collected", "not_collected", "student_meals", "cancel_meal_collection"],
  },
  guests: {
    description: "Guest meals: register a guest, mark served, guest payment, cancel, guest prices and guest revenue.",
    tools: ["guest_meals", "guest_revenue", "guest_prices", "add_guest_meal", "guest_served", "guest_payment", "cancel_guest_meal", "set_guest_price"],
  },
  expenses: {
    description: "What the mess spent: record, change, delete or show expenses. Bills can be sent as a photo.",
    tools: ["expense_report", "expense_details", "record_expense", "change_expense", "delete_expense"],
  },
  stock: {
    description: "Inventory: stock levels, purchases and suppliers, used, wasted, counted, new item, low-stock level, expiry.",
    tools: ["stock_list", "low_stock", "expiry_alerts", "stock_history", "add_stock", "record_purchase", "use_stock", "waste_stock", "count_stock", "add_stock_item", "set_low_stock_level"],
  },
  kitchen: {
    description: "Kitchen: cooking status, how much to cook, shortages and shortage reports from the kitchen.",
    tools: ["kitchen_status", "reported_shortages", "shortage_reports", "update_shortage_report", "decide_shortage", "low_stock"],
  },
  delivery: {
    description: "Tiffin delivery: trips, partners, create, cancel or complete a trip, confirm a delivery.",
    tools: ["delivery_trips", "delivery_partners", "create_delivery_trip", "cancel_delivery_trip", "complete_delivery_trip", "confirm_delivery"],
  },
  staff: {
    description: "Kitchen staff and delivery partners: list, invitations, attendance, remove or bring back.",
    tools: ["staff_list", "staff_attendance", "staff_history", "mark_staff_attendance", "remove_staff", "restore_staff"],
  },
  messages: {
    description: "Messages: announcements to students, past announcements, notifications, WhatsApp connection, undelivered messages, chats.",
    tools: ["send_announcement", "announcement_history", "send_fee_reminders", "notifications", "mark_notifications_read", "whatsapp_status", "recent_chats"],
  },
  reports: {
    description: "Reports: monthly report, analytics for a period, activity log, expenses, revenue, what students said about the food (ratings, feedback).",
    tools: ["monthly_report", "period_report", "activity_log", "expense_report", "revenue", "guest_revenue", "student_meals", "meal_feedback"],
  },
  settings: {
    description: "Mess profile and settings: name, city, timings, UPI accounts, WhatsApp connection, links.",
    tools: ["mess_settings", "set_mess_city", "upi_accounts", "whatsapp_status", "joining_link", "menu_link", "student_page_link", "platform_invoice"],
  },
} as const satisfies Record<string, { description: string; tools: readonly string[] }>;
export type OwnerArea = keyof typeof OWNER_AREAS;

/** Everyday requests, answered with one model call. */
export const OWNER_CORE: readonly string[] = ["today_summary", "pending_dues", "revenue", "find_student", "mess_menu", "low_stock", "staff_attendance", "add_student", "record_payment", "record_expense", "set_menu", "send_announcement", "dashboard_link", "cancel_request"];

const OPENER = "open_";
/** More areas than this in one message is a sign the model did not understand. */
const MAX_AREAS = 2;

const catalogued = new Set<string>([...OWNER_CORE, ...Object.values(OWNER_AREAS).flatMap((a): readonly string[] => a.tools)]);

export const areaOpeners: readonly ModelTool[] = Object.entries(OWNER_AREAS).map(([area, a]) => ({ name: `${OPENER}${area}`, description: `More functions. ${a.description}` }));

export const areaOf = (toolName: string): OwnerArea | null => {
  const area = toolName.startsWith(OPENER) ? toolName.slice(OPENER.length) : "";
  return Object.hasOwn(OWNER_AREAS, area) ? (area as OwnerArea) : null;
};

/** The first question: the everyday tools, and any tool this catalogue does not know. */
export const coreTools = (tools: readonly AgentTool[]): AgentTool[] => tools.filter((t) => OWNER_CORE.includes(t.name) || !catalogued.has(t.name));

export function areaTools(tools: readonly AgentTool[], areas: readonly OwnerArea[]): AgentTool[] {
  const wanted = new Set(areas.slice(0, MAX_AREAS).flatMap((a): readonly string[] => OWNER_AREAS[a].tools));
  return tools.filter((t) => wanted.has(t.name));
}
