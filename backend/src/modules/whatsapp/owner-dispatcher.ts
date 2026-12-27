import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { fromDbDate } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { createShortageReportService, reportLine } from "../shortage-reports/shortage-report.service.js";
import { readOwnAttendance } from "../attendance/attendance.service.js";
import { retryDelayMs, WHATSAPP_MAX_ATTEMPTS, WHATSAPP_STALE_SENDING_MS } from "./domain.js";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";
import { createDeliveryService } from "../delivery/delivery.service.js";
import { driverAssignedText, driverCancelledText, driverEndedText, driverHelpText, driverLinkedText, driverReopenedText, driverResultText, tripsText } from "./driver-text.js";
import { createOwnerInfoReader, isOwnerDataTopic, loadOwnerAccesses, loadPartnerAccess, loadStaffAccess } from "./owner-info.js";
import { staffHelpText, staffLinkedText, staffReportHelpText, staffMonthText, staffTodayText, linkedText, linkFailedText, linkLimitText, messListText, messSetText, noAccessText, noPendingText, ownerHelpText, unlinkedText } from "./owner-text.js";
import { WhatsAppSendError, type WhatsAppProvider } from "./provider.js";
import { hasOpenWindow, NEEDS_TEMPLATE } from "./session-window.js";
import { asSenders, type WhatsAppSenders } from "./senders.js";
import type { DeliveryStatus, DispatchResult } from "./dispatcher.js";

/**
 * The messwala's reply queue (Phase 2A). The same rules as the student queue (dispatcher.ts): rows are claimed with
 * FOR UPDATE SKIP LOCKED, an attempt is counted, a permanent error fails the row, a temporary one backs off (30 s,
 * doubling, at most 10 minutes) and fails after five attempts, a crashed sender's row is re-queued after five minutes.
 * Disabled provider: nothing is claimed.
 *
 * Immediately before sending, access is checked AGAIN from the database: the link must be live (the "unlinked" reply is
 * the one exception), the account active, and for an answer about a mess the user must still be a live MESSWALA of that
 * very mess. A reply that is no longer allowed is CANCELLED, never sent. The text is built here, from live data, and is
 * never stored; a student search text (`arg`) is cleared as soon as the row is finished.
 */

interface ClaimedRow {
  id: string;
  link_id: string | null;
  /** LINK_FAILED / LINK_LIMIT: the sender's own number (they have no link). */
  to_phone: string | null;
  detail: string | null;
  mess_id: string | null;
  topic: string;
  date: Date | null;
  arg: string | null;
  action_id: string | null;
  attempts: number;
  /** The mess whose number was messaged: the reply leaves from that number. */
  via_mess_id: string | null;
}

export function createOwnerDispatcher(prisma: PrismaClient, sender: WhatsAppProvider | WhatsAppSenders, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);
  const senders = asSenders(sender);
  const nowOf = async () => (await readClock(prisma, "UTC", options)).now;
  const reader = createOwnerInfoReader(prisma, options);
  const reports = createShortageReportService(prisma);
  const delivery = createDeliveryService(prisma, options.clock ? { clock: options.clock } : {});

  /** Only the runner that claimed the row (still SENDING) records its result; the search text goes with it. */
  async function finish(id: string, data: Prisma.WhatsAppOwnerMessageUpdateManyMutationInput, final = true): Promise<void> {
    await prisma.whatsAppOwnerMessage.updateMany({ where: { id, status: "SENDING" }, data: final ? { ...data, arg: null, toPhone: null } : data });
  }

  async function processRow(row: ClaimedRow, result: DispatchResult): Promise<void> {
    const now = await nowOf();
    // The reply to a failed "LINK <code>": to the sender's own number, nothing about any mess or account.
    if (row.link_id === null) {
      if (!row.to_phone || (row.topic !== "LINK_FAILED" && row.topic !== "LINK_LIMIT")) return notAllowed(row, now, result);
      return deliver(row, now, row.to_phone, row.topic === "LINK_LIMIT" ? linkLimitText() : linkFailedText(row.detail ?? "INVALID"), result);
    }
    const link = await prisma.whatsAppOwnerLink.findUnique({ where: { id: row.link_id }, select: { userId: true, phone: true, revokedAt: true, selectedMessId: true, user: { select: { status: true } } } });
    const mayReply = link && link.user.status === "ACTIVE" && (link.revokedAt === null || row.topic === "UNLINKED");
    if (!link || !mayReply) {
      await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: link?.revokedAt ? "UNLINKED" : "NOT_ALLOWED" });
      result.cancelled += 1;
      return;
    }

    const all = await loadOwnerAccesses(prisma, link.userId);
    const accesses = row.via_mess_id && row.topic !== "UNLINKED" ? all.filter((a) => a.messId === row.via_mess_id) : all;
    const access = row.mess_id ? accesses.find((a) => a.messId === row.mess_id) : undefined;
    // Staff replies rest on the live kitchen membership of that one mess, never on owner access.
    const staff = row.topic.startsWith("STAFF_") && row.mess_id ? await loadStaffAccess(prisma, link.userId, row.mess_id) : null;
    if (row.topic.startsWith("STAFF_") && !staff) return notAllowed(row, now, result);
    // Delivery replies rest on the live partner membership of that one mess, and read only that partner's own trips.
    const driver = row.topic.startsWith("DRIVER_") && row.mess_id ? await loadPartnerAccess(prisma, link.userId, row.mess_id) : null;
    if (row.topic.startsWith("DRIVER_") && !driver) return notAllowed(row, now, result);
    const driverTenant = driver ? { messId: driver.messId, membershipId: driver.membershipId, role: "DELIVERY_PARTNER" as const, permissions: ROLE_PERMISSIONS.DELIVERY_PARTNER } : null;
    let text: string;
    switch (row.topic) {
      case "DRIVER_HELP":
        text = driverHelpText(driver!.messName);
        break;
      case "DRIVER_LINKED":
        text = driverLinkedText(driver!.messName);
        break;
      case "DRIVER_TRIPS":
        text = tripsText(driver!.messName, (await delivery.myTrips(driverTenant!)).items);
        break;
      case "DRIVER_RESULT":
        text = driverResultText(driver!.messName, row.arg ?? "STATE", (await delivery.myTrips(driverTenant!)).items);
        break;
      case "DRIVER_ASSIGNED": {
        if (!row.arg) return notAllowed(row, now, result);
        try {
          const trip = await delivery.myTrip(driverTenant!, row.arg); // only if it is THIS partner's trip
          if (trip.status !== "PLANNED") return notAllowed(row, now, result);
          text = driverAssignedText(driver!.messName, trip.serviceDate, trip.stops.length);
        } catch (err) {
          if (err instanceof AppError) return notAllowed(row, now, result);
          throw err;
        }
        break;
      }
      case "DRIVER_CANCELLED":
      case "DRIVER_ENDED":
      case "DRIVER_REOPENED": {
        if (!row.arg) return notAllowed(row, now, result);
        // Only this partner's own trip, and only while it still is what the notice says (a later change makes it stale).
        const trip = await prisma.deliveryTrip.findFirst({ where: { id: row.arg, messId: driver!.messId, partnerMemberId: driver!.membershipId }, select: { status: true, serviceDate: true, _count: { select: { stops: true } } } });
        const wanted = row.topic === "DRIVER_CANCELLED" ? ["CANCELLED"] : row.topic === "DRIVER_ENDED" ? ["COMPLETED"] : ["PLANNED", "ACTIVE"];
        if (!trip || !wanted.includes(trip.status)) return notAllowed(row, now, result);
        const date = fromDbDate(trip.serviceDate);
        text = row.topic === "DRIVER_CANCELLED" ? driverCancelledText(driver!.messName, date) : row.topic === "DRIVER_ENDED" ? driverEndedText(driver!.messName, date) : driverReopenedText(driver!.messName, date, trip._count.stops);
        break;
      }
      case "STAFF_HELP":
        text = staffHelpText();
        break;
      case "STAFF_LINKED":
        text = staffLinkedText(staff!.messName);
        break;
      case "STAFF_ATTEND":
      case "STAFF_MONTH": {
        const own = await readOwnAttendance(prisma, staff!.messId, staff!.membershipId, fromDbDate(row.date as Date));
        if (row.topic === "STAFF_MONTH") text = staffMonthText(staff!.messName, own);
        else {
          const { timeZone } = await prisma.mess.findUniqueOrThrow({ where: { id: staff!.messId }, select: { timeZone: true } });
          text = staffTodayText(staff!.messName, own.date, own.today, { in: own.checkInAt ?? null, out: own.checkOutAt ?? null, timeZone });
        }
        break;
      }
      case "STAFF_REPORT": {
        if (!row.arg || row.arg === "HELP") {
          text = staffReportHelpText(staff!.messName);
          break;
        }
        const duplicate = row.arg.startsWith("DUP:");
        const report = await reports.get({ messId: staff!.messId, membershipId: staff!.membershipId, role: "KITCHEN_STAFF", permissions: [] }, duplicate ? row.arg.slice(4) : row.arg);
        text = duplicate ? `${staff!.messName}: that is already reported: ${reportLine(report)}. Nothing new was added.` : `${staff!.messName}: reported to the messwala: ${reportLine(report)}.`;
        break;
      }
      case "STAFF_REPORTS": {
        const rows = await reports.list({ messId: staff!.messId, membershipId: staff!.membershipId, role: "KITCHEN_STAFF", permissions: [] }, { reportedBy: link.userId, limit: 8 });
        text = rows.length ? `${staff!.messName} · your reports\n${rows.map((r) => `${r.date}: ${reportLine(r)} — ${r.status.toLowerCase()}`).join("\n")}` : `${staff!.messName}: you have not reported any shortage.`;
        break;
      }
      case "UNLINKED":
        text = unlinkedText();
        break;
      case "LINKED":
        text = accesses.length > 0 ? linkedText(accesses.map((a) => a.messName)) : noAccessText();
        break;
      case "HELP":
        text = accesses.length > 0 ? ownerHelpText(accesses.length > 1) : noAccessText();
        break;
      case "NO_ACCESS":
        text = noAccessText();
        break;
      case "MESS_LIST":
        text = accesses.length > 0 ? messListText(accesses.map((a) => a.messName), accesses.findIndex((a) => a.messId === link.selectedMessId) >= 0 ? accesses.findIndex((a) => a.messId === link.selectedMessId) : null) : noAccessText();
        break;
      case "MESS_SET":
        if (!access) return notAllowed(row, now, result);
        text = messSetText(access.messName);
        break;
      case "SHORTAGE_ALERT": {
        if (!access || !row.arg) return notAllowed(row, now, result);
        const report = await reports.get(access.tenant, row.arg);
        const stock = report.inventory ? `\nStock on record: ${report.inventory.balance} ${report.inventory.unit.toLowerCase()} of ${report.inventory.name}` : "";
        text = `${access.messName} · shortage reported by ${report.reportedByName}\n${reportLine(report)}${stock}\nSee Shortages in the dashboard. Students have not been told.`;
        break;
      }
      case "NO_PENDING":
        text = noPendingText();
        break;
      case "ASK_CONFIRM":
      case "ACTION_RESULT": {
        // Read the stored request for THIS mess only; a request that is no longer waiting is never sent.
        if (!access || !row.action_id) return notAllowed(row, now, result);
        const action = await prisma.whatsAppOwnerAction.findFirst({ where: { id: row.action_id, messId: access.messId, linkId: row.link_id }, select: { id: true, kind: true, params: true, code: true, result: true } });
        const rendered = action ? await reader.renderAction(row.topic, action, access) : null;
        if (rendered === null) return notAllowed(row, now, result);
        text = rendered;
        break;
      }
      default: {
        // An answer about one mess: that mess must still be one of this user's own, and the topic one we know.
        if (!access || !isOwnerDataTopic(row.topic)) return notAllowed(row, now, result);
        text = await reader.render({ topic: row.topic, access, date: row.date ? fromDbDate(row.date) : null, arg: row.arg });
      }
    }

    return deliver(row, now, link.phone, text, result);
  }

  /** Hands one finished reply to the mess's own provider and records what happened. */
  async function deliver(row: ClaimedRow, now: Date, to: string, text: string, result: DispatchResult): Promise<void> {
    const provider = row.via_mess_id || senders.name !== "meta" ? await senders.forMess(row.via_mess_id ?? "") : null;
    if (!provider) {
      await finish(row.id, { status: "QUEUED", attempts: row.attempts - 1, nextAttemptAt: new Date(now.getTime() + 60_000), lastError: "NOT_CONNECTED" }, false);
      result.retried += 1;
      return;
    }

    // An alert nobody asked for just now: free text, so only inside the messwala's own 24-hour window.
    if (row.topic === "SHORTAGE_ALERT" && row.via_mess_id && provider.needsOpenWindow?.({ kind: "OWNER_INFO", to: to, text }) && !(await hasOpenWindow(prisma, row.via_mess_id, to, await nowOf()))) {
      await finish(row.id, { status: "TEMPLATE_REQUIRED", lastError: "TEMPLATE_REQUIRED" });
      result.templateRequired += 1;
      return;
    }

    const begun = await prisma.whatsAppOwnerMessage.updateMany({ where: { id: row.id, status: "SENDING", attempts: row.attempts }, data: { sendStartedAt: await nowOf() } });
    if (begun.count === 0) return;

    try {
      const accepted = await provider.send({ kind: "OWNER_INFO", to: to, text }, `owner:${row.id}:${row.attempts}`);
      const sentAt = await nowOf();
      await prisma.whatsAppOwnerMessage.updateMany({ where: { id: row.id, status: { in: ["SENDING", "UNCERTAIN"] } }, data: { status: "SENT", sentAt, providerMessageId: accepted.providerMessageId, lastError: null, arg: null, toPhone: null } });
      result.sent += 1;
    } catch (err) {
      const at = await nowOf();
      const code = err instanceof WhatsAppSendError ? err.code.slice(0, 100) : "SEND_ERROR";
      if (!(err instanceof WhatsAppSendError) || err.uncertain) {
        await finish(row.id, { status: "UNCERTAIN", lastError: code });
        result.uncertain += 1;
        return;
      }
      if (NEEDS_TEMPLATE.has(code)) {
        await finish(row.id, { status: "TEMPLATE_REQUIRED", lastError: code });
        result.templateRequired += 1;
        return;
      }
      const retryable = err.retryable;
      if (code === "PROVIDER_AUTH_FAILED" && row.via_mess_id) await senders.authFailed?.(row.via_mess_id);
      if (!retryable || row.attempts >= WHATSAPP_MAX_ATTEMPTS) {
        await finish(row.id, { status: "FAILED", failedAt: at, lastError: code });
        result.failed += 1;
      } else {
        await finish(row.id, { status: "QUEUED", sendStartedAt: null, nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: code }, false);
        result.retried += 1;
      }
    }
  }

  async function notAllowed(row: ClaimedRow, now: Date, result: DispatchResult): Promise<void> {
    await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: "NOT_ALLOWED" });
    result.cancelled += 1;
  }

  return {
    /** Sends what is due, up to `limit` replies. Never throws for one reply's failure. */
    async run(limit = 20): Promise<DispatchResult> {
      const result: DispatchResult = { sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 };
      if (!senders.enabled) return result;
      const ready = await senders.readyMessIds();
      const now = await nowOf();
      const stale = new Date(now.getTime() - WHATSAPP_STALE_SENDING_MS);
      await prisma.$executeRaw`
        UPDATE whatsapp_owner_messages SET status = 'UNCERTAIN'::whatsapp_message_status, arg = NULL, last_error = 'SEND_UNCONFIRMED', updated_at = ${now}::timestamptz
         WHERE status = 'SENDING' AND send_started_at IS NOT NULL AND last_attempt_at < ${stale}::timestamptz`;
      await prisma.$executeRaw`
        UPDATE whatsapp_owner_messages
           SET status = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN 'FAILED'::whatsapp_message_status ELSE 'QUEUED'::whatsapp_message_status END,
               failed_at = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN ${now}::timestamptz ELSE failed_at END,
               arg = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN NULL ELSE arg END,
               last_error = 'WORKER_LOST', next_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
         WHERE status = 'SENDING' AND last_attempt_at < ${stale}::timestamptz`;
      const claimed = await prisma.$queryRaw<ClaimedRow[]>`
        WITH due AS (
          SELECT id FROM whatsapp_owner_messages o
           WHERE status = 'QUEUED' AND next_attempt_at <= ${now}::timestamptz
             AND (${ready === null} OR COALESCE((SELECT i.mess_id FROM whatsapp_inbound i WHERE i.id = o.inbound_id), o.mess_id)::text = ANY(${ready ?? []}::text[]))
           ORDER BY next_attempt_at, id
           LIMIT ${limit}
           FOR UPDATE SKIP LOCKED
        )
        UPDATE whatsapp_owner_messages m
           SET status = 'SENDING', attempts = m.attempts + 1, last_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
          FROM due WHERE m.id = due.id
        RETURNING m.id::text, m.link_id::text, m.to_phone, m.detail, m.mess_id::text, m.topic, m.date, m.arg, m.action_id::text, m.attempts,
          COALESCE((SELECT i.mess_id FROM whatsapp_inbound i WHERE i.id = m.inbound_id), m.mess_id)::text AS via_mess_id`;
      for (const row of claimed) {
        try {
          await processRow(row, result);
        } catch {
          if ((await prisma.whatsAppOwnerMessage.count({ where: { id: row.id, sendStartedAt: { not: null } } })) > 0) continue;
          const at = await nowOf();
          if (row.attempts >= WHATSAPP_MAX_ATTEMPTS) await finish(row.id, { status: "FAILED", failedAt: at, lastError: "INTERNAL_ERROR" });
          else await finish(row.id, { status: "QUEUED", nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: "INTERNAL_ERROR" }, false);
          result.retried += 1;
        }
      }
      return result;
    },

    /** Whether a reply with this provider id is ours (the webhook's receipt-race check). */
    async knows(providerMessageId: string): Promise<boolean> {
      return (await prisma.whatsAppOwnerMessage.count({ where: { providerMessageId } })) > 0;
    },

    /** A provider receipt, forward only (the same rules as the student queue). Returns whether anything changed. */
    async recordStatus(input: { providerMessageId: string; status: DeliveryStatus; at: Date; errorCode?: string }): Promise<boolean> {
      const where = { providerMessageId: input.providerMessageId };
      if (input.status === "DELIVERED") return (await prisma.whatsAppOwnerMessage.updateMany({ where: { ...where, status: "SENT" }, data: { status: "DELIVERED", deliveredAt: input.at } })).count > 0;
      if (input.status === "READ") return (await prisma.whatsAppOwnerMessage.updateMany({ where: { ...where, status: { in: ["SENT", "DELIVERED"] } }, data: { status: "READ", readAt: input.at } })).count > 0;
      return (
        await prisma.whatsAppOwnerMessage.updateMany({
          where: { ...where, status: { in: ["SENT", "DELIVERED"] } },
          data: { status: "FAILED", failedAt: input.at, lastError: (input.errorCode ?? "PROVIDER_FAILED").slice(0, 100) },
        })
      ).count > 0;
    },
  };
}

export type OwnerDispatcher = ReturnType<typeof createOwnerDispatcher>;
