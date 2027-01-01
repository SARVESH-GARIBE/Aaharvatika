/**
 * @aaharvatika/shared — public entry point.
 *
 * Holds only contracts used by BOTH backend and frontend:
 *   - Zod schemas and inferred types for API requests/responses (contracts/<module>/)
 *   - enums (e.g. mess roles)
 *   - permission keys
 *
 * Never put business rules, secrets, Prisma types or Node-only code here:
 * everything exported from this package ends up in the browser bundle.
 */
export * from "./permissions.js";
export * from "./contracts/auth/auth.contract.js";
export * from "./contracts/auth/student-auth.contract.js";
export * from "./contracts/student-access/student-access.contract.js";
export * from "./contracts/mess/mess.contract.js";
export * from "./contracts/student/student.contract.js";
export * from "./contracts/staff-invitation/staff-invitation.contract.js";
export * from "./contracts/join/join.contract.js";
export * from "./contracts/delivery/delivery.contract.js";
export * from "./contracts/demo-import/demo-import.contract.js";
export * from "./contracts/student-import/student-import.contract.js";
export * from "./contracts/menu/menu.contract.js";
export * from "./contracts/menu/menu-share.contract.js";
export * from "./contracts/meals/meals.contract.js";
export * from "./contracts/billing/billing.contract.js";
export * from "./contracts/billing/ledger.contract.js";
export * from "./contracts/billing/engine.contract.js";
export * from "./contracts/closures/closures.contract.js";
export * from "./contracts/operations/today.contract.js";
export * from "./contracts/whatsapp/whatsapp.contract.js";
export * from "./contracts/shortages/shortages.contract.js";
export * from "./contracts/announcements/announcements.contract.js";
export * from "./contracts/meal-requests/meal-requests.contract.js";
export * from "./contracts/activity/activity.contract.js";
export * from "./contracts/reports/reports.contract.js";
export * from "./contracts/analytics/analytics.contract.js";
export * from "./contracts/notifications/notifications.contract.js";
export * from "./contracts/inventory/inventory.contract.js";
export * from "./contracts/assistant/assistant.contract.js";
export * from "./contracts/attendance/attendance.contract.js";
export * from "./contracts/expenses/expenses.contract.js";
export * from "./contracts/payments/razorpay.contract.js";
export * from "./contracts/payments/platform-billing.contract.js";
export * from "./contracts/guest-meals/guest-meals.contract.js";
export * from "./contracts/payments/upi.contract.js";
export * from "./contracts/demo-import/demo-import.contract.js";
export * from "./contracts/student-import/student-import.contract.js";
export * from "./contracts/student-attendance/student-attendance.contract.js";
export * from "./contracts/whatsapp/whatsapp-inbox.contract.js";
export * from "./contracts/fee-reminders/fee-reminders.contract.js";
