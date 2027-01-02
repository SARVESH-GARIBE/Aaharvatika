import type { Prisma } from "../../generated/prisma/client.js";
import { notifyFromAudit, type NotifyDb } from "../notifications/notify.js";

/** Security-relevant actions. Add new ones here so they stay discoverable and consistent. */
export type AuditAction =
  | "auth.registered"
  | "auth.login_succeeded"
  | "auth.student_login_succeeded"
  | "auth.login_failed"
  | "auth.logged_out"
  | "auth.profile_updated"
  | "auth.language_changed"
  | "auth.password_changed"
  | "auth.password_reset_requested"
  | "auth.password_reset"
  | "expense.created"
  | "expense.updated"
  | "expense.voided"
  | "expense.stock_added"
  | "inventory.batch_cleared"
  | "mess.upi_id_changed"
  | "mess.created"
  | "mess.city_changed"
  | "mess.status_changed"
  | "mess.time_zone_changed"
  | "member.added"
  | "staff_invitation.created"
  | "staff_invitation.revoked"
  | "whatsapp.agent_switched"
  | "join.link_rotated"
  | "join.link_disabled"
  | "join.verified"
  | "join.approved"
  | "join.rejected"
  | "member.role_changed"
  | "member.deactivated"
  | "member.reactivated"
  | "member.marked_wrong_number"
  | "member.renamed"
  | "students.imported"
  | "fee_reminders.queued"
  | "demo_import.completed"
  | "meal_type.created"
  | "meal_type.renamed"
  | "meal_type.reordered"
  | "meal_type.archived"
  | "meal_type.restored"
  | "meal_service_window.set"
  | "menu_template.created"
  | "menu_template.updated"
  | "menu_template.archived"
  | "menu_template.restored"
  | "menu_settings.changed"
  | "menu_override.set"
  | "menu_override.cleared"
  | "menu.published"
  | "menu.withdrawn"
  | "meal_pass.issued"
  | "meal_pass.purged"
  | "meal.collected"
  | "meal.cooking_status_changed"
  | "meal_collection.voided"
  | "billing_policy.set"
  | "billing_plan.created"
  | "billing_plan.versioned"
  | "billing_plan.archived"
  | "billing_plan.restored"
  | "billing_item.created"
  | "billing_item.versioned"
  | "billing_item.archived"
  | "billing_item.restored"
  | "subscription.started"
  | "subscription.ended"
  | "subscription.plan_changed"
  | "subscription.item_changed"
  | "payment.recorded"
  | "payment.flagged_possible_duplicate"
  | "refund.recorded"
  | "ledger.adjusted"
  | "ledger.reversed"
  | "billing_cycle.opened"
  | "billing_cycle.closed"
  | "meal_adjustment.recorded"
  | "meal_adjustment.recorded_late"
  | "meal_adjustment.cancelled"
  | "meal_adjustment.cancelled_late"
  | "billing.late_correction_posted"
  | "billing.uncovered_collection_dismissed"
  | "billing.outbox_retry_requested"
  | "closure.created"
  | "closure.lifted"
  | "weekly_off.created"
  | "weekly_off.ended"
  | "whatsapp.invite_created"
  | "whatsapp.invite_revoked"
  | "whatsapp.opted_in"
  | "whatsapp.auto_messages_updated"
  | "whatsapp.opted_out"
  | "whatsapp.number_connected"
  | "whatsapp.number_disconnected"
  | "whatsapp.owner_link_code_created"
  | "whatsapp.owner_linked"
  | "whatsapp.owner_unlinked"
  | "whatsapp.owner_action_requested"
  | "whatsapp.owner_action_confirmed"
  | "shortage.reported"
  | "shortage.authorized"
  | "shortage.dismissed"
  | "shortage_report.created"
  | "shortage_report.updated"
  | "announcement.sent"
  | "meal_request.submitted"
  | "meal_request.decided"
  | "meal_alternative.created"
  | "meal_alternative.retired"
  | "menu.share_link_enabled"
  | "menu.share_link_rotated"
  | "menu.share_link_disabled"
  | "inventory.item_created"
  | "inventory.item_updated"
  | "inventory.stock_recorded"
  | "attendance.marked"
  | "attendance.corrected"
  | "attendance.checked_out"
  | "delivery_address.updated"
  | "delivery_trip.created"
  | "delivery_trip.started"
  | "delivery_trip.completed"
  | "delivery_trip.cancelled"
  | "delivery_trip.reopened"
  | "delivery_stop.delivered"
  | "delivery_stop.confirmed"
  | "delivery_delay.reported"
  | "delivery_link.issued"
  | "delivery_link.revoked"
  | "platform_invoice.issued"
  | "platform_invoice.paid"
  | "platform_payment.needs_review"
  | "guest_price.set"
  | "guest_meal.created"
  | "guest_meal.collected"
  | "guest_meal.cancelled"
  | "guest_payment.recorded"
  | "guest_payment.cancelled";

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  messId?: string | null;
  targetType?: "user" | "mess" | "member" | "meal_type" | "menu_template" | "menu_day" | "menu_publication" | "meal_pass"
    | "meal_collection"
    | "billing_policy"
    | "billing_plan"
    | "billing_item"
    | "subscription"
    | "payment"
    | "refund"
    | "ledger_entry"
    | "billing_cycle"
    | "meal_adjustment"
    | "billing_outbox"
    | "meal_closure"
    | "weekly_off"
    | "staff_invitation"
    | "whatsapp_invite"
    | "meal_shortage"
    | "shortage_report"
    | "announcement"
    | "meal_request"
    | "meal_alternative"
    | "inventory_item"
    | "expense"
  | "staff_attendance"
  | "delivery_trip"
  | "delivery_stop"
  | "delivery_address"
  | "platform_invoice"
  | "guest_meal"
  | "guest_price";
  targetId?: string;
  /** Non-sensitive details only — never passwords, tokens or hashes. */
  metadata?: Prisma.InputJsonObject;
  ipAddress?: string | undefined;
}

/** Anything that can insert an audit row (and the notifications it causes): the Prisma client or a transaction client. */
type AuditWriter = Pick<Prisma.TransactionClient, "auditLog"> & NotifyDb;

/**
 * Writes one audit row. Pass the TRANSACTION client when the audited change happens in a
 * transaction, so the change and its audit record are committed (or rolled back) together.
 */
export async function recordAudit(db: AuditWriter, entry: AuditEntry): Promise<void> {
  const row = await db.auditLog.create({
    data: {
      action: entry.action,
      actorUserId: entry.actorUserId ?? null,
      messId: entry.messId ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
      ipAddress: entry.ipAddress?.slice(0, 45) ?? null,
    },
    select: { id: true },
  });
  // In-app notifications ride the same write (and the same transaction), once per event.
  await notifyFromAudit(db, entry, row.id);
}
