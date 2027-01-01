import { studentLinkPath } from "@aaharvatika/shared";
import { createStudentLinkService } from "../student-page/student-link.service.js";
import { createMealRequestService } from "../meal-requests/meal-request.service.js";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { ABOUT_CLOSED_MEALS, announcementText } from "../announcements/announcement.service.js";
import { closureCovers, positionInWindow } from "../meals/domain.js";
import { PassRefusedError, type MealsService, type PassRefusal } from "../meals/meals.service.js";
import { dayMealKey } from "../menus/domain/days.js";
import { fromDbDate, versionsOf, windowsOf } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { canReceiveWhatsApp } from "../students/eligibility.js";
import { retryDelayMs, WHATSAPP_MAX_ATTEMPTS, WHATSAPP_STALE_SENDING_MS } from "./domain.js";
import { readFees } from "../fee-reminders/fee-reminders.service.js";
import { feeSentence } from "../fee-reminders/text.js";
import { createNotifications } from "../notifications/notify.js";
import { WhatsAppSendError, type OutboundMessage, type WhatsAppProvider } from "./provider.js";
import { hasOpenWindow, NEEDS_TEMPLATE } from "./session-window.js";
import { isLang } from "./lang.js";
import { asSenders, type WhatsAppSenders } from "./senders.js";
import { createStudentInfoReader, isInfoTopic } from "./student-info.js";

/**
 * The outbound WhatsApp queue (W2). Rows are claimed with FOR UPDATE SKIP LOCKED (QUEUED → SENDING, attempt counted),
 * so concurrent runners never send the same row. For each row, immediately before sending, consent and the
 * student's status are checked again; a MEAL_PASS row then asks the meal-pass service for a FRESH pass (every
 * eligibility, menu, closure, billing and window rule applies; it revokes the previous pass, D7). Tokens exist only
 * in memory between issue and send.
 *
 * Results: accepted → SENT (never "delivered" until the provider says so); permanent error → FAILED; retryable
 * rejection → QUEUED with backoff, FAILED after 5 attempts; delivery unknown (no answer, or a crash after the send
 * began) → UNCERTAIN, recorded and never sent again. A crash before the send began is re-queued after 5 minutes.
 * Disabled provider → nothing is claimed; messages wait.
 */

const REPLY_REFUSALS: ReadonlySet<PassRefusal> = new Set([
  "NOT_SUBSCRIBED",
  "NOT_PUBLISHED",
  "CLOSED",
  "NO_SERVICE_TIME",
  "NOT_YET_OPEN",
  "WINDOW_OVER",
  "ALREADY_COLLECTED",
]);

interface ClaimedRow {
  id: string;
  mess_id: string;
  member_id: string;
  kind: "OPT_IN_CONFIRMED" | "MEAL_PASS" | "PASS_UNAVAILABLE" | "COLLECTION_CONFIRMED" | "SHORTAGE_NOTICE" | "STUDENT_INFO" | "ANNOUNCEMENT" | "REQUEST_DECISION" | "FEE_REMINDER" | "TIFFIN_ARRIVED";
  date: Date | null;
  meal_type_id: string | null;
  detail: string | null;
  attempts: number;
  inbound_id: string | null;
  info_page: number | null;
  collection_id: string | null;
  shortage_id: string | null;
  info_topic: string | null;
  announcement_id: string | null;
  meal_request_id: string | null;
  delivery_stop_id: string | null;
  info_lang: string | null;
}

export interface DispatchResult {
  sent: number;
  failed: number;
  retried: number;
  cancelled: number;
  uncertain: number;
  templateRequired: number;
}

export type DeliveryStatus = "DELIVERED" | "READ" | "FAILED";

/** An arrival message that could not go out for this long is old news: the tiffin has been found or eaten. */
const TIFFIN_NEWS_MS = 3 * 3_600_000;

export type DispatcherOptions = MenuTxOptions & {
  /** The web app's public address, for the private link in an arrival message. Without it the message carries no link. */
  appBaseUrl?: string;
};

export function createWhatsAppDispatcher(prisma: PrismaClient, sender: WhatsAppProvider | WhatsAppSenders, meals: MealsService, options: DispatcherOptions = {}) {
  assertClockSeamAllowed(options);
  const senders = asSenders(sender);
  const nowOf = async () => (await readClock(prisma, "UTC", options)).now;
  const closures = createClosureLookup(prisma);
  const requests = createMealRequestService(prisma, options);
  const info = createStudentInfoReader(prisma, options);
  const pageLinks = createStudentLinkService(prisma);

  /** Why a shortage notice must no longer go out, or null: closed, menu withdrawn, or collection over. */
  async function shortageStale(messId: string, date: string, mealTypeId: string, now: Date): Promise<string | null> {
    const key = dayMealKey(date, mealTypeId);
    const current = (await versionsOf(prisma, messId, date, date)).get(key);
    if (!current || current.state !== "PUBLISHED") return "NOT_PUBLISHED";
    if (closureCovers((await closures.forDates(messId, [date])).get(date), mealTypeId)) return "CLOSED";
    const window = (await windowsOf(prisma, messId, date, date, false)).get(key);
    if (!window || positionInWindow(now, window) === "AFTER") return "WINDOW_OVER";
    return null;
  }
  const activeCollection = (messId: string, memberId: string, date: Date, mealTypeId: string) =>
    prisma.mealCollection.findFirst({ where: { messId, memberId, date, mealTypeId, void: { is: null } }, select: { id: true } });

  async function finish(id: string, data: Prisma.WhatsAppMessageUpdateManyMutationInput): Promise<void> {
    // Only the runner that claimed the row (still SENDING) records its result.
    await prisma.whatsAppMessage.updateMany({ where: { id, status: "SENDING" }, data });
  }

  async function processRow(row: ClaimedRow, result: DispatchResult): Promise<void> {
    const now = await nowOf();
    const member = await prisma.messMember.findFirst({
      where: { messId: row.mess_id, id: row.member_id },
      select: {
        role: true,
        deactivatedAt: true,
        wrongNumberAt: true,
        whatsappConfirmedAt: true,
        whatsappOptedOutAt: true,
        user: { select: { phone: true, status: true } },
        mess: { select: { name: true, status: true, timeZone: true } },
      },
    });
    const allowed = member && canReceiveWhatsApp(member) && member.mess.status !== "SUSPENDED" && member.user.status === "ACTIVE" && member.user.phone;
    if (!member || !allowed) {
      await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: member?.whatsappOptedOutAt ? "OPTED_OUT" : "NOT_ALLOWED" });
      result.cancelled += 1;
      return;
    }
    const to = member.user.phone as string;

    let message: OutboundMessage;
    let passId: string | null = null;
    if (row.kind === "MEAL_PASS") {
      const date = fromDbDate(row.date as Date);
      const mealTypeId = row.meal_type_id as string;
      try {
        const pass = await meals.issuePass({ messId: row.mess_id, memberId: row.member_id, date, mealTypeId, channel: "WHATSAPP" });
        const type = await prisma.mealType.findFirstOrThrow({ where: { messId: row.mess_id, id: mealTypeId }, select: { name: true } });
        passId = pass.passId;
        message = { kind: "MEAL_PASS", to, messName: member.mess.name, mealName: type.name, date, token: pass.token, validFrom: pass.validFrom, validUntil: pass.validUntil, timeZone: member.mess.timeZone };
      } catch (err) {
        if (!(err instanceof PassRefusedError)) throw err;
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: err.refusal });
        result.cancelled += 1;
        if (REPLY_REFUSALS.has(err.refusal)) {
          // Tell the student why (once per pass message).
          await prisma.whatsAppMessage.createMany({
            data: [{ messId: row.mess_id, memberId: row.member_id, kind: "PASS_UNAVAILABLE", detail: err.refusal, dedupeKey: `unavailable:${row.id}`, inboundId: row.inbound_id, nextAttemptAt: now }],
            skipDuplicates: true,
          });
        }
        return;
      }
    } else if (row.kind === "COLLECTION_CONFIRMED") {
      // Only a collection that still counts is confirmed.
      const c = await prisma.mealCollection.findFirst({
        where: { messId: row.mess_id, id: row.collection_id as string },
        select: { createdAt: true, date: true, void: { select: { id: true } }, publishedMeal: { select: { mealTypeName: true } } },
      });
      if (!c || c.void) {
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: "VOIDED" });
        result.cancelled += 1;
        return;
      }
      message = { kind: "COLLECTION_CONFIRMED", to, messName: member.mess.name, mealName: c.publishedMeal.mealTypeName, date: fromDbDate(c.date), collectedAt: c.createdAt, timeZone: member.mess.timeZone };
    } else if (row.kind === "SHORTAGE_NOTICE") {
      const date = fromDbDate(row.date as Date);
      const mealTypeId = row.meal_type_id as string;
      // The claim already required "not collected"; re-check (cheap) and the meal itself.
      const stale = (await activeCollection(row.mess_id, row.member_id, row.date as Date, mealTypeId)) ? "COLLECTED" : await shortageStale(row.mess_id, date, mealTypeId, now);
      if (stale) {
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: stale });
        result.cancelled += 1;
        return;
      }
      const shortage = await prisma.mealShortage.findFirstOrThrow({ where: { messId: row.mess_id, id: row.shortage_id as string }, select: { itemNames: true, mealType: { select: { name: true } } } });
      message = { kind: "SHORTAGE_NOTICE", to, messName: member.mess.name, mealName: shortage.mealType.name, date, itemNames: shortage.itemNames };
    } else if (row.kind === "ANNOUNCEMENT") {
      const a = await prisma.announcement.findFirstOrThrow({ where: { messId: row.mess_id, id: row.announcement_id as string }, select: { kind: true, message: true, mealType: { select: { name: true } } } });
      const date = row.date ? fromDbDate(row.date) : null;
      // What was true when it was confirmed may no longer be: collected, skipped, closed or past means no message.
      let stale: string | null = null;
      if (date && row.meal_type_id) {
        const mealTypeId = row.meal_type_id;
        if (date < (await readClock(prisma, member.mess.timeZone, options)).businessDate) stale = "DATE_PASSED";
        else if (await activeCollection(row.mess_id, row.member_id, row.date as Date, mealTypeId)) stale = "COLLECTED";
        else if (await prisma.mealAdjustment.count({ where: { messId: row.mess_id, memberId: row.member_id, date: row.date as Date, mealTypeId, kind: "SKIP", cancelledAt: null } })) stale = "SKIPPED";
        else if (!ABOUT_CLOSED_MEALS.has(a.kind) && closureCovers((await closures.forDates(row.mess_id, [date])).get(date), mealTypeId)) stale = "CLOSED";
      }
      if (stale) {
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: stale });
        result.cancelled += 1;
        return;
      }
      message = { kind: "ANNOUNCEMENT", to, messName: member.mess.name, text: announcementText({ date, mealName: a.mealType?.name ?? null, message: a.message }) };
    } else if (row.kind === "REQUEST_DECISION") {
      // Where the student's own request stands, read when it is sent.
      message = { kind: "STUDENT_INFO", to, messName: member.mess.name, text: await requests.text(member.mess.name, row.meal_request_id as string) };
    } else if (row.kind === "STUDENT_INFO") {
      // A reply to the student's own question: built now from live data (menu, billing, plan), never stored.
      if (!isInfoTopic(row.info_topic)) {
        await finish(row.id, { status: "FAILED", failedAt: now, lastError: "BAD_INFO_TOPIC" });
        result.failed += 1;
        return;
      }
      const text = await info.render({ messId: row.mess_id, memberId: row.member_id, messName: member.mess.name, topic: row.info_topic, date: row.date ? fromDbDate(row.date) : null, page: row.info_page, lang: isLang(row.info_lang) ? row.info_lang : "en" });
      message = { kind: "STUDENT_INFO", to, messName: member.mess.name, text };
    } else if (row.kind === "FEE_REMINDER") {
      // Built now from the live ledger: a student who has paid since the click is not reminded.
      const month = fromDbDate(row.date as Date).slice(0, 7);
      const [fee] = await readFees(prisma, row.mess_id, month, row.member_id);
      if (!fee) {
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: "NOT_DUE" });
        result.cancelled += 1;
        return;
      }
      const who = await prisma.messMember.findFirst({ where: { messId: row.mess_id, id: row.member_id }, select: { displayName: true } });
      message = { kind: "FEE_REMINDER", to, messName: member.mess.name, studentName: who?.displayName ?? "", month, sentence: feeSentence(fee.charged > 0n ? Number(fee.charged) : null, Number(fee.balance)) };
    } else if (row.kind === "TIFFIN_ARRIVED") {
      const stop = await prisma.deliveryStop.findFirstOrThrow({ where: { messId: row.mess_id, id: row.delivery_stop_id as string }, select: { status: true, deliveredAt: true, trip: { select: { mealTypeId: true } } } });
      const stale = stop.status !== "DELIVERED" ? "ALREADY_CONFIRMED" : !stop.deliveredAt || now.getTime() - stop.deliveredAt.getTime() > TIFFIN_NEWS_MS ? "TOO_LATE" : null;
      if (stale) {
        await finish(row.id, { status: "CANCELLED", cancelledAt: now, detail: stale });
        result.cancelled += 1;
        return;
      }
      const meal = stop.trip.mealTypeId ? await prisma.mealType.findFirst({ where: { messId: row.mess_id, id: stop.trip.mealTypeId }, select: { name: true } }) : null;
      // The secret is made only once it is certain that the message goes out (below).
      message = { kind: "TIFFIN_ARRIVED", to, messName: member.mess.name, mealName: meal?.name ?? null, link: options.appBaseUrl ?? null };
    } else if (row.kind === "PASS_UNAVAILABLE") {
      message = { kind: "PASS_UNAVAILABLE", to, messName: member.mess.name, reason: row.detail ?? "UNAVAILABLE" };
    } else {
      message = { kind: "OPT_IN_CONFIRMED", to, messName: member.mess.name };
    }

    const provider = await senders.forMess(row.mess_id);
    if (!provider) {
      // Disconnected since it was claimed: wait, without spending an attempt.
      await finish(row.id, { status: "QUEUED", attempts: row.attempts - 1, nextAttemptAt: new Date(now.getTime() + 60_000), lastError: "NOT_CONNECTED", passId });
      result.retried += 1;
      return;
    }

    // Business-initiated messages: without a template they need the student's open window.
    const initiated = row.kind === "REQUEST_DECISION" || message.kind === "COLLECTION_CONFIRMED" || message.kind === "SHORTAGE_NOTICE" || message.kind === "ANNOUNCEMENT" || message.kind === "TIFFIN_ARRIVED";
    if (initiated && provider.needsOpenWindow?.(message) && !(await hasOpenWindow(prisma, row.mess_id, to, await nowOf()))) {
      await finish(row.id, { status: "TEMPLATE_REQUIRED", lastError: "TEMPLATE_REQUIRED" });
      result.templateRequired += 1;
      return;
    }

    if (message.kind === "TIFFIN_ARRIVED" && options.appBaseUrl) {
      const { token } = await pageLinks.issue(row.mess_id, row.member_id, now);
      message = { ...message, link: new URL(studentLinkPath(token), options.appBaseUrl).href };
    }

    // From this mark on, a lost worker means delivery is unknown.
    const begun = await prisma.whatsAppMessage.updateMany({ where: { id: row.id, status: "SENDING", attempts: row.attempts }, data: { sendStartedAt: await nowOf() } });
    if (begun.count === 0) return;

    try {
      const accepted = await provider.send(message, `${row.id}:${row.attempts}`);
      const at = await nowOf();
      // An acceptance is a fact even if recovery gave up on this worker meanwhile.
      await prisma.whatsAppMessage.updateMany({ where: { id: row.id, status: { in: ["SENDING", "UNCERTAIN"] } }, data: { status: "SENT", sentAt: at, providerMessageId: accepted.providerMessageId, passId, lastError: null } });
      result.sent += 1;
    } catch (err) {
      const at = await nowOf();
      const code = err instanceof WhatsAppSendError ? err.code.slice(0, 100) : "SEND_ERROR";
      // An error that is not the provider's own answer says nothing about delivery.
      if (!(err instanceof WhatsAppSendError) || err.uncertain) {
        await finish(row.id, { status: "UNCERTAIN", lastError: code, passId });
        result.uncertain += 1;
        return;
      }
      if (NEEDS_TEMPLATE.has(code)) {
        await finish(row.id, { status: "TEMPLATE_REQUIRED", lastError: code, passId });
        result.templateRequired += 1;
        return;
      }
      const retryable = err.retryable;
      if (code === "PROVIDER_AUTH_FAILED") await senders.authFailed?.(row.mess_id);
      if (!retryable || row.attempts >= WHATSAPP_MAX_ATTEMPTS) {
        await finish(row.id, { status: "FAILED", failedAt: at, lastError: code, passId });
        result.failed += 1;
        // One notice per mess per day, however many messages fail: enough to look, never a flood.
        await createNotifications(prisma, row.mess_id, `whatsapp-failed:${at.toISOString().slice(0, 10)}`, [
          {
            audience: "MESSWALA",
            kind: "whatsapp_failed",
            severity: "WARNING",
            important: true,
            title: "Some WhatsApp messages could not be delivered",
            body: "Students may not have received a pass or notice. They can still be served with a manual pass.",
            link: `/m/${row.mess_id}/whatsapp`,
          },
        ]);
      } else {
        await finish(row.id, { status: "QUEUED", sendStartedAt: null, nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: code, passId });
        result.retried += 1;
      }
    }
  }

  return {
    /** Sends what is due, up to `limit` messages. Never throws for one message's failure. */
    async run(limit = 20): Promise<DispatchResult> {
      const result: DispatchResult = { sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 };
      if (!senders.enabled) return result;
      const ready = await senders.readyMessIds();
      const now = await nowOf();
      const stale = new Date(now.getTime() - WHATSAPP_STALE_SENDING_MS);
      // A crashed sender. Once the send had begun, delivery is unknown: recorded, never resent.
      await prisma.$executeRaw`
        UPDATE whatsapp_messages SET status = 'UNCERTAIN'::whatsapp_message_status, last_error = 'SEND_UNCONFIRMED', updated_at = ${now}::timestamptz
         WHERE status = 'SENDING' AND send_started_at IS NOT NULL AND last_attempt_at < ${stale}::timestamptz`;
      // It never reached the provider: out of attempts → FAILED, else try again.
      await prisma.$executeRaw`
        UPDATE whatsapp_messages
           SET status = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN 'FAILED'::whatsapp_message_status ELSE 'QUEUED'::whatsapp_message_status END,
               failed_at = CASE WHEN attempts >= ${WHATSAPP_MAX_ATTEMPTS} THEN ${now}::timestamptz ELSE failed_at END,
               last_error = 'WORKER_LOST', next_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
         WHERE status = 'SENDING' AND last_attempt_at < ${stale}::timestamptz`;
      // A queued shortage notice of a student who has an active collection is never sent (normally the collection
      // already cancelled it in its own transaction).
      await prisma.$executeRaw`
        UPDATE whatsapp_messages w
           SET status = 'CANCELLED', cancelled_at = ${now}::timestamptz, detail = 'COLLECTED', updated_at = ${now}::timestamptz
         WHERE w.status = 'QUEUED' AND w.kind = 'SHORTAGE_NOTICE'
           AND EXISTS (SELECT 1 FROM meal_collections c
                        WHERE c.mess_id = w.mess_id AND c.member_id = w.member_id AND c.date = w.date AND c.meal_type_id = w.meal_type_id
                          AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id))`;
      // Claim. For a shortage notice the move to SENDING is conditional on "no active collection" in the SAME
      // statement (spec 02 §13.3): a collection that committed first is never followed by its notice.
      const claimed = await prisma.$queryRaw<ClaimedRow[]>`
        WITH due AS (
          SELECT id FROM whatsapp_messages w
           WHERE status = 'QUEUED' AND next_attempt_at <= ${now}::timestamptz
             AND (${ready === null} OR w.mess_id::text = ANY(${ready ?? []}::text[]))
             AND (w.kind <> 'SHORTAGE_NOTICE' OR NOT EXISTS (
                   SELECT 1 FROM meal_collections c
                    WHERE c.mess_id = w.mess_id AND c.member_id = w.member_id AND c.date = w.date AND c.meal_type_id = w.meal_type_id
                      AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)))
           ORDER BY next_attempt_at, id
           LIMIT ${limit}
           FOR UPDATE SKIP LOCKED
        )
        UPDATE whatsapp_messages m
           SET status = 'SENDING', attempts = m.attempts + 1, last_attempt_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
          FROM due WHERE m.id = due.id
        RETURNING m.id::text, m.mess_id::text, m.member_id::text, m.kind::text AS kind, m.date, m.meal_type_id::text, m.detail, m.attempts, m.inbound_id::text, m.collection_id::text, m.shortage_id::text, m.info_topic, m.info_page, m.info_lang, m.announcement_id::text, m.meal_request_id::text, m.delivery_stop_id::text`;
      for (const row of claimed) {
        try {
          await processRow(row, result);
        } catch {
          // Unexpected (e.g. the database). If the send had begun, leave the row for recovery (→ UNCERTAIN).
          if ((await prisma.whatsAppMessage.count({ where: { id: row.id, sendStartedAt: { not: null } } })) > 0) continue;
          const at = await nowOf();
          await finish(row.id, row.attempts >= WHATSAPP_MAX_ATTEMPTS
            ? { status: "FAILED", failedAt: at, lastError: "INTERNAL_ERROR" }
            : { status: "QUEUED", nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lastError: "INTERNAL_ERROR" });
          result.retried += 1;
        }
      }
      return result;
    },

    /**
     * A provider status callback (for the future verified webhook): moves a message forward only
     * (SENT → DELIVERED → READ; FAILED from SENT or DELIVERED, e.g. an undeliverable number). Unknown ids and
     * backwards or repeated updates are ignored. Returns whether anything changed.
     */
    /** Whether a message with this provider id was recorded (the webhook's receipt-race check). */
    async knows(providerMessageId: string): Promise<boolean> {
      return (await prisma.whatsAppMessage.count({ where: { providerMessageId } })) > 0;
    },

    async recordStatus(input: { providerMessageId: string; status: DeliveryStatus; at: Date; errorCode?: string }): Promise<boolean> {
      const where = { providerMessageId: input.providerMessageId };
      if (input.status === "DELIVERED") {
        return (await prisma.whatsAppMessage.updateMany({ where: { ...where, status: "SENT" }, data: { status: "DELIVERED", deliveredAt: input.at } })).count > 0;
      }
      if (input.status === "READ") {
        return (await prisma.whatsAppMessage.updateMany({ where: { ...where, status: { in: ["SENT", "DELIVERED"] } }, data: { status: "READ", readAt: input.at } })).count > 0;
      }
      if (input.errorCode && NEEDS_TEMPLATE.has(input.errorCode)) {
        return (await prisma.whatsAppMessage.updateMany({ where: { ...where, status: "SENT" }, data: { status: "TEMPLATE_REQUIRED", lastError: input.errorCode } })).count > 0;
      }
      return (
        await prisma.whatsAppMessage.updateMany({
          where: { ...where, status: { in: ["SENT", "DELIVERED"] } },
          data: { status: "FAILED", failedAt: input.at, lastError: (input.errorCode ?? "PROVIDER_FAILED").slice(0, 100) },
        })
      ).count > 0;
    },
  };
}

export type WhatsAppDispatcher = ReturnType<typeof createWhatsAppDispatcher>;
