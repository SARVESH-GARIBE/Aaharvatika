import { z } from "zod";

/**
 * Pending-fee reminders (messwala only). The list is read from the billing ledger; nothing here changes a balance.
 * Amounts are whole paise (numbers). "Due date" is not a concept in billing today, so none is reported.
 */
export const FEE_REMINDER_STATUSES = ["UNPAID", "PARTIALLY_PAID", "OVERDUE"] as const;
export type FeeReminderStatus = (typeof FEE_REMINDER_STATUSES)[number];

export const feeReminderQuerySchema = z.object({
  /** YYYY-MM: balances as at the end of that month. Default: the current month of the mess. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  status: z.enum(FEE_REMINDER_STATUSES).optional(),
  memberId: z.uuid().optional(),
  /** Only students owing at least this much. */
  minOutstandingPaise: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
});
export type FeeReminderQuery = z.infer<typeof feeReminderQuerySchema>;

/** Why a reminder cannot be sent to this student. */
export type FeeReminderBlock = "NOT_CONNECTED" | "NO_PHONE" | "NO_CONSENT" | "OPTED_OUT" | "INACTIVE";

export type FeeReminderDelivery = "QUEUED" | "SENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "UNSUPPORTED";

export interface FeeReminderItem {
  memberId: string;
  studentName: string;
  /** The student's registered mobile number (E.164). Shown to the messwala only. */
  phone: string | null;
  /** YYYY-MM */
  month: string;
  /** What was charged in the month (fees and add-ons, before credits); null when nothing was charged in it. */
  totalFeePaise: number | null;
  /** Payments received in the month. */
  paidPaise: number;
  /** The whole outstanding balance (including anything carried from earlier months). */
  outstandingPaise: number;
  /** The part of the balance that was already owed before this month began. */
  carriedOverPaise: number;
  status: FeeReminderStatus;
  dueDate: null;
  /** YYYY-MM-DD of the latest payment, if any. */
  lastPaymentDate: string | null;
  canSend: boolean;
  blockedBy: FeeReminderBlock | null;
  /** The exact message a reminder sends today. */
  message: string;
  lastReminder: { messageId: string; status: FeeReminderDelivery; at: string } | null;
}

export interface FeeReminderListResponse {
  messName: string;
  month: string;
  items: FeeReminderItem[];
  totals: { students: number; outstandingPaise: number; overdueStudents: number; sendable: number };
  whatsapp: { connected: boolean; templateConfigured: boolean };
}

export const sendFeeRemindersSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  memberIds: z.array(z.uuid()).min(1).max(300),
});
export type SendFeeRemindersRequest = z.infer<typeof sendFeeRemindersSchema>;

export type FeeReminderOutcome = "QUEUED" | "ALREADY_SENT_TODAY" | "UNSUPPORTED" | "NOT_DUE";
export interface SendFeeRemindersResponse {
  results: { memberId: string; studentName: string; outcome: FeeReminderOutcome; reason: FeeReminderBlock | null; messageId: string | null }[];
  totals: { queued: number; alreadySent: number; unsupported: number; notDue: number };
}

export const feeReminderStatusQuerySchema = z.object({ ids: z.string().min(1).max(15_000) });
export interface FeeReminderStatusResponse {
  items: { messageId: string; memberId: string; status: FeeReminderDelivery; error: string | null; at: string | null }[];
}
