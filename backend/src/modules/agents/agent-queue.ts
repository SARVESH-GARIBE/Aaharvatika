import type { Logger } from "pino";
import { Prisma } from "../../generated/prisma/client.js";
import type { PrismaClient } from "../../config/database.js";
import type { PastExchange, ToolModel } from "../assistant/gemini.client.js";
import type { OwnerToolOptions } from "./owner-tools/context.js";
import type { DeliveryStatus } from "../whatsapp/dispatcher.js";
import { hashSender, normalizeSender, parseCommand, retryDelayMs } from "../whatsapp/domain.js";
import { parseOwnerCommand, parseStaffCommand } from "../whatsapp/owner-intents.js";
import { WhatsAppSendError, type OutboundMessage } from "../whatsapp/provider.js";
import { asSenders, type WhatsAppSenders } from "../whatsapp/senders.js";
import type { WhatsAppProvider } from "../whatsapp/provider.js";
import type { InboundMessage } from "../whatsapp/whatsapp.service.js";
import { createAgent, principalFor, type Plan } from "./agent.js";
import { loadDraft, type Draft } from "./owner-tools/drafts.js";
import { contactIn } from "./owner-tools/kit.js";
import { redact } from "./redact.js";
import type { Principal } from "./sender-context.js";
import type { AgentTool } from "./tool-gate.js";

/**
 * Free-form WhatsApp messages for the agents. The webhook only records a job and returns; `run` (a sweep) asks the
 * model, runs the chosen tools and sends. Rules:
 *
 *  - one job per inbound message, and one person's messages are answered in order;
 *  - the reply text is built at send time and never stored;
 *  - the model is retried; a send is retried only when the provider says it was NOT accepted. If a worker dies after
 *    starting a send, the job fails as SEND_UNCONFIRMED and is not sent again: a missed reply over a double one;
 *  - the switches, the sender's access and the limits are checked again when the job runs.
 */
export const AGENT_LIMITS = {
  perSenderPerMinute: 5,
  perSenderPerDay: 40,
  perMessPerDay: 300,
  perMessTokensPerDay: 300_000,
  /** The messwala runs the mess from the chat: one change can take four or five messages. Counted apart from the others. */
  messwalaPerMinute: 15,
  messwalaPerDay: 300,
  messwalaTokensPerDay: 1_500_000,
};
export type AgentLimits = typeof AGENT_LIMITS;
/** Use by everyone but the messwala, who has limits of their own. */
export const notMesswala = (messId: string): Prisma.AssistantUsageWhereInput => ({ user: { memberships: { none: { messId, role: "MESSWALA" } } } });

export const AGENT_MAX_ATTEMPTS = 3;
export const AGENT_RETENTION_DAYS = 30;
/** How long a claimed job stays with its worker before another may take it over. */
export const AGENT_LEASE_MS = 90_000;
/** Reading a photographed bill (two local passes and possibly a model) takes longer than answering a question. */
const MEDIA_LEASE_MS = 240_000;
/** What a message that is only a picture is remembered as. */
const PHOTO = "[photo]";
/** Older than this, WhatsApp no longer accepts a free-text reply. */
const REPLY_WINDOW_MS = 23 * 60 * 60_000;
const HISTORY_TURNS = 6;
const HISTORY_MS = 24 * 60 * 60_000;

export { redact } from "./redact.js";

export interface AgentRunResult {
  sent: number;
  failed: number;
  retried: number;
  cancelled: number;
  uncertain: number;
}

export type EnqueueOutcome = { outcome: "AGENT_QUEUED" | "DUPLICATE" };

interface Deps {
  model: ToolModel | null;
  /** The functions offered; the full set over this database when left out. */
  tools?: AgentTool[];
  limits?: AgentLimits;
  billing?: OwnerToolOptions;
  timeoutMs?: number;
  logger?: Logger;
  clock?: () => Date;
  /** How long a claim lasts; only tests shorten it. */
  leaseMs?: number;
}

export function createAgentQueue(prisma: PrismaClient, deps: Deps) {
  const agent = createAgent(prisma, deps);
  const limits = deps.limits ?? AGENT_LIMITS;
  const clock = deps.clock ?? (() => new Date());
  const startOfDay = (now: Date) => new Date(now.toISOString().slice(0, 10));
  const warn = (what: string, err?: unknown) => deps.logger?.warn({ reason: err instanceof Error ? err.name : undefined }, what);

  /**
   * Only what neither keyword assistant understands. JOIN, STOP, PASS, MENU, LINK, YES and the rest never come here.
   * While the messwala is answering a question ("Which day?" "Today") a short answer may look like a keyword: then only
   * the commands that cannot be an answer keep their keyword meaning, and NO stops the unfinished request.
   */
  function isFreeForm(principal: Principal, text: string, draft: Draft | null): boolean {
    const student = parseCommand(text).command;
    const owner = parseOwnerCommand(text).command;
    if (draft) return !["JOIN", "STOP", "PASS", "YES"].includes(student) && !["LINK", "UNLINK", "O_MESS", "O_HELP", "O_YES", "O_AUTH", "O_DISMISS", "O_USED"].includes(owner);
    // "Plans" or "timings" from a messwala is a question about the mess, not a student asking for their own.
    if (principal.role === "MESSWALA") return owner === "O_OTHER" && !["JOIN", "STOP", "PASS", "YES", "NO"].includes(student);
    if (student !== "OTHER") return false;
    if (owner === "LINK" || owner === "UNLINK") return false;
    return principal.role === "STUDENT" || parseStaffCommand(text) === "S_OTHER";
  }

  /** null: not ours (off, a keyword, unknown sender, over a limit); the keyword assistants carry on as before. */
  async function enqueue(msg: InboundMessage): Promise<EnqueueOutcome | null> {
    const phone = normalizeSender(msg.from);
    const media = msg.media;
    const text = msg.text.trim() || (media ? media.caption?.trim() || PHOTO : "");
    const messId = msg.messId;
    if (!deps.model || !messId || !phone || !text || !msg.providerMessageId || msg.providerMessageId.length > 128) return null;
    const principal = await principalFor(prisma, { messId, phone });
    if (!principal) return null;
    // Pictures are read only for the messwala: they are bills for the expense book.
    if (media && principal.role !== "MESSWALA") return null;
    const draft = principal.role === "MESSWALA" ? await loadDraft(prisma, principal.linkId, messId, clock()) : null;
    if (!media && !isFreeForm(principal, text, draft)) return null;
    const mess = await prisma.mess.findUnique({ where: { id: messId }, select: { assistantEnabled: true } });
    if (!mess?.assistantEnabled) return null;

    const now = clock();
    return prisma.$transaction(async (tx) => {
      // One at a time per mess, so simultaneous messages cannot slip past a limit.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent:${messId}`}))::text`;
      if (await tx.whatsAppInbound.findUnique({ where: { providerMessageId: msg.providerMessageId }, select: { id: true } })) return { outcome: "DUPLICATE" as const };

      const mine = { messId, userId: principal.userId };
      const owner = principal.role === "MESSWALA";
      const today = startOfDay(now);
      const [minute, day, messDay, tokens] = await Promise.all([
        tx.agentJob.count({ where: { ...mine, createdAt: { gt: new Date(now.getTime() - 60_000) } } }),
        tx.agentJob.count({ where: { ...mine, createdAt: { gte: today } } }),
        tx.agentJob.count({ where: { messId, role: { not: "MESSWALA" }, createdAt: { gte: today } } }),
        tx.assistantUsage.aggregate({ where: { messId, day: today, ...(owner ? { userId: principal.userId } : notMesswala(messId)) }, _sum: { inputTokens: true, outputTokens: true } }),
      ]);
      const spent = (tokens._sum.inputTokens ?? 0) + (tokens._sum.outputTokens ?? 0);
      const over = owner
        ? minute >= limits.messwalaPerMinute || day >= limits.messwalaPerDay || spent >= limits.messwalaTokensPerDay
        : minute >= limits.perSenderPerMinute || day >= limits.perSenderPerDay || messDay >= limits.perMessPerDay || spent >= limits.perMessTokensPerDay;
      // The messwala is told once that a limit is reached; after that, and for everybody else, only the keywords answer.
      const notice: Plan | null = over && owner && minute <= limits.messwalaPerMinute && day <= limits.messwalaPerDay ? { kind: "reply", code: "limit" } : null;
      if (over && !notice) return null;

      const inbound = await tx.whatsAppInbound.create({
        data: { providerMessageId: msg.providerMessageId, senderHash: hashSender(phone), userId: principal.userId, messId, command: principal.role === "MESSWALA" ? "O_OTHER" : principal.role === "KITCHEN_STAFF" ? "S_OTHER" : "OTHER", outcome: "AGENT_QUEUED", receivedAt: now },
        select: { id: true },
      });
      await tx.agentJob.create({
        data: { inboundId: inbound.id, messId, userId: principal.userId, role: principal.role, membershipId: principal.membershipId, message: redact(text).slice(0, 500), ...(principal.role === "MESSWALA" ? { contact: contactIn(text), mediaId: media?.id ?? null } : {}), ...(notice ? { plan: notice as unknown as Prisma.InputJsonValue } : {}), nextAttemptAt: now, createdAt: now },
      });
      return { outcome: "AGENT_QUEUED" as const };
    });
  }

  interface Claimed {
    id: string;
    mess_id: string;
    user_id: string;
    role: Principal["role"];
    membership_id: string;
    message: string;
    contact: string | null;
    media_id: string | null;
    plan: Plan | null;
    attempts: number;
    created_at: Date;
  }

  /** Changes a job only while this worker's claim on it still stands (it may have been cancelled or taken over). */
  const mine = (job: Claimed) => ({ id: job.id, status: "PROCESSING" as const, attempts: job.attempts });
  const cleared = { message: null, plan: Prisma.DbNull, contact: null, mediaId: null, lockedUntil: null };

  async function end(job: Claimed, status: "CANCELLED" | "FAILED" | "UNCERTAIN", reason: string, result: AgentRunResult): Promise<void> {
    const done = await prisma.agentJob.updateMany({ where: mine(job), data: { ...cleared, status, lastError: reason, finishedAt: clock() } });
    if (done.count > 0) result[status === "CANCELLED" ? "cancelled" : status === "FAILED" ? "failed" : "uncertain"] += 1;
  }

  async function again(job: Claimed, reason: string, delayMs: number, result: AgentRunResult, keepAttempt = true): Promise<void> {
    const done = await prisma.agentJob.updateMany({
      where: mine(job),
      data: { status: "PENDING", lastError: reason, lockedUntil: null, sendStartedAt: null, nextAttemptAt: new Date(clock().getTime() + delayMs), ...(keepAttempt ? {} : { attempts: job.attempts - 1 }) },
    });
    if (done.count > 0) result.retried += 1;
  }

  /** The number to answer, if the person still has exactly the access they asked with. */
  async function recipient(job: Claimed): Promise<{ principal: Principal; phone: string } | null> {
    const phone =
      job.role === "STUDENT"
        ? (await prisma.messMember.findFirst({ where: { id: job.membership_id, messId: job.mess_id, userId: job.user_id }, select: { user: { select: { phone: true } } } }))?.user.phone
        : (await prisma.whatsAppOwnerLink.findFirst({ where: { userId: job.user_id, revokedAt: null }, select: { phone: true } }))?.phone;
    if (!phone) return null;
    const principal = await principalFor(prisma, { messId: job.mess_id, phone });
    return principal && principal.role === job.role && principal.userId === job.user_id && principal.membershipId === job.membership_id ? { principal, phone } : null;
  }

  async function history(job: Claimed): Promise<PastExchange[]> {
    const rows = await prisma.conversationTurn.findMany({
      where: { messId: job.mess_id, userId: job.user_id, role: job.role, createdAt: { gt: new Date(clock().getTime() - HISTORY_MS) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_TURNS,
      select: { message: true, tools: true },
    });
    return rows.reverse();
  }

  async function count(job: Claimed, usage: { inputTokens: number; outputTokens: number }): Promise<void> {
    const key = { userId: job.user_id, messId: job.mess_id, day: startOfDay(clock()) };
    await prisma.assistantUsage.upsert({
      where: { userId_messId_day: key },
      create: { ...key, requests: 1, ...usage },
      update: { requests: { increment: 1 }, inputTokens: { increment: usage.inputTokens }, outputTokens: { increment: usage.outputTokens } },
    });
  }

  async function answer(job: Claimed, senders: WhatsAppSenders, result: AgentRunResult): Promise<void> {
    if (clock().getTime() - job.created_at.getTime() > REPLY_WINDOW_MS) return end(job, "CANCELLED", "TOO_OLD", result);
    const mess = await prisma.mess.findUnique({ where: { id: job.mess_id }, select: { name: true, assistantEnabled: true } });
    if (!deps.model || !mess?.assistantEnabled) return end(job, "CANCELLED", "DISABLED", result);
    const to = await recipient(job);
    if (!to) return end(job, "CANCELLED", "ACCESS_ENDED", result);
    const provider: WhatsAppProvider | null = await senders.forMess(job.mess_id);
    if (!provider) return again(job, "NOT_CONNECTED", 60_000, result, false);

    let plan = job.plan;
    if (!plan) {
      try {
        if (job.media_id) plan = { kind: "tools", calls: [{ name: "read_bill_photo", args: {} }] };
        else {
          const draft = to.principal.role === "MESSWALA" ? await loadDraft(prisma, to.principal.linkId, job.mess_id, clock()) : null;
          const stop = draft !== null && parseOwnerCommand(job.message).command === "O_NO";
          const planned = stop ? { plan: { kind: "tools" as const, calls: [{ name: "cancel_request", args: {} }] }, usage: { inputTokens: 0, outputTokens: 0 } } : await agent.plan(to.principal, job.message, await history(job), draft);
          await count(job, planned.usage);
          plan = planned.plan;
        }
      } catch (err) {
        warn("Agent model call failed", err);
        await count(job, { inputTokens: 0, outputTokens: 0 });
        if (job.attempts < AGENT_MAX_ATTEMPTS) return again(job, "MODEL_FAILED", retryDelayMs(job.attempts), result);
        plan = { kind: "reply", code: "unavailable" };
      }
      // Saved with the turn, in one step, and only if the job was not cancelled meanwhile (STOP, removal…).
      const chosen: Plan = plan;
      const gaveUp = chosen.kind === "reply" && chosen.code === "unavailable";
      const saved = await prisma.$transaction(async (tx) => {
        const held = await tx.agentJob.updateMany({ where: mine(job), data: { plan: chosen as unknown as Prisma.InputJsonValue } });
        if (held.count === 0) return false;
        if (!gaveUp) {
          const tools = chosen.kind === "tools" ? chosen.calls.map((c) => c.name) : [`reply:${chosen.code}`];
          await tx.conversationTurn.createMany({ data: [{ messId: job.mess_id, userId: job.user_id, role: job.role, jobId: job.id, message: job.message, tools, createdAt: clock() }], skipDuplicates: true });
        }
        return true;
      });
      if (!saved) return;
    }

    let failure = plan.kind === "reply" && plan.code === "unavailable" ? "MODEL_FAILED" : null;
    let rendered;
    try {
      const { media_id: mediaId } = job;
      rendered = await agent.render(to.principal, plan, {
        contact: job.contact,
        ...(mediaId ? { media: () => (provider.media ? provider.media(mediaId) : Promise.reject(new WhatsAppSendError("MEDIA_UNAVAILABLE", false))) } : {}),
      });
    } catch (err) {
      if (job.attempts < AGENT_MAX_ATTEMPTS) throw err;
      warn("Agent tool failed", err);
      rendered = agent.fixed(to.principal, "unavailable");
      failure = "TOOL_FAILED";
    }
    const message: OutboundMessage =
      to.principal.role === "STUDENT" ? { kind: "STUDENT_INFO", to: to.phone, messName: mess.name, text: rendered.text } : { kind: "OWNER_INFO", to: to.phone, text: rendered.text, ...(rendered.confirm ? { confirm: rendered.confirm } : rendered.choices?.length ? { choices: rendered.choices } : {}) };

    // The last gate before anything leaves: after this mark the job is never sent a second time.
    const started = await prisma.agentJob.updateMany({ where: mine(job), data: { sendStartedAt: clock() } });
    if (started.count === 0) return;
    let providerMessageId: string;
    try {
      providerMessageId = (await provider.send(message, job.id)).providerMessageId;
    } catch (err) {
      if (!(err instanceof WhatsAppSendError) || err.uncertain) return end(job, "UNCERTAIN", "SEND_UNCONFIRMED", result);
      if (err.code === "PROVIDER_AUTH_FAILED") await senders.authFailed?.(job.mess_id);
      if (err.retryable && job.attempts < AGENT_MAX_ATTEMPTS) return again(job, "SEND_REFUSED", retryDelayMs(job.attempts), result);
      return end(job, "FAILED", err.code.slice(0, 40), result);
    }
    // Recorded even if the job was cancelled while sending: it did go out.
    await prisma.agentJob.update({
      where: { id: job.id },
      data: { ...cleared, status: failure ? "FAILED" : "COMPLETED", lastError: failure, providerMessageId, delivery: "SENT", finishedAt: clock() },
    });
    result.sent += 1;
  }

  /** Takes back jobs from a worker that stopped. */
  async function recover(now: Date): Promise<void> {
    const lost = { status: "PROCESSING" as const, lockedUntil: { lt: now } };
    await prisma.agentJob.updateMany({ where: { ...lost, sendStartedAt: { not: null } }, data: { ...cleared, status: "UNCERTAIN", lastError: "SEND_UNCONFIRMED", finishedAt: now } });
    await prisma.agentJob.updateMany({ where: { ...lost, attempts: { gte: AGENT_MAX_ATTEMPTS } }, data: { ...cleared, status: "FAILED", lastError: "WORKER_LOST", finishedAt: now } });
    await prisma.agentJob.updateMany({ where: lost, data: { status: "PENDING", lockedUntil: null, lastError: "WORKER_LOST", nextAttemptAt: now } });
  }

  /** At most one job per conversation, oldest first; SKIP LOCKED lets several workers share the queue. */
  const claim = (now: Date, ready: string[] | null, limit: number, only: "text" | "media" | null) => prisma.$queryRaw<Claimed[]>`
    WITH due AS (
      SELECT j.id FROM agent_jobs j
       WHERE j.status = 'PENDING' AND j.next_attempt_at <= ${now}::timestamptz
         AND (${only === null} OR (j.media_id IS NOT NULL) = ${only === "media"})
         AND (${ready === null} OR j.mess_id::text = ANY(${ready ?? []}::text[]))
         AND NOT EXISTS (SELECT 1 FROM agent_jobs e
                          WHERE e.mess_id = j.mess_id AND e.user_id = j.user_id AND e.role = j.role
                            AND e.status IN ('PENDING', 'PROCESSING') AND (e.created_at, e.id) < (j.created_at, j.id))
       ORDER BY j.created_at, j.id
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE agent_jobs a
       SET status = 'PROCESSING', attempts = a.attempts + 1, locked_until = ${now}::timestamptz + make_interval(secs => CASE WHEN a.media_id IS NULL THEN ${(deps.leaseMs ?? AGENT_LEASE_MS) / 1000}::float8 ELSE ${(deps.leaseMs ?? MEDIA_LEASE_MS) / 1000}::float8 END)
      FROM due WHERE a.id = due.id
    RETURNING a.id::text, a.mess_id::text, a.user_id::text, a.role, a.membership_id::text, a.message, a.contact, a.media_id, a.plan, a.attempts, a.created_at`;

  return {
    enqueue,
    handleInbound: enqueue,

    /**
     * Works through what is due. Never throws for one job's failure. `only` lets the server read bill photos apart from
     * the questions, so that a slow photo keeps nobody else waiting.
     */
    async run(sender: WhatsAppProvider | WhatsAppSenders, limit = 20, only: "text" | "media" | null = null): Promise<AgentRunResult> {
      const result: AgentRunResult = { sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0 };
      const senders = asSenders(sender);
      if (!senders.enabled) return result;
      await recover(clock());
      const ready = await senders.readyMessIds();
      for (let done = 0; done < limit; ) {
        const jobs = await claim(clock(), ready, Math.min(limit - done, only === "media" ? 2 : 5), only);
        if (jobs.length === 0) break;
        done += jobs.length;
        await Promise.all(
          jobs.map(async (job) => {
            try {
              await answer(job, senders, result);
            } catch (err) {
              warn("Agent job failed", err);
              if (job.attempts >= AGENT_MAX_ATTEMPTS) await end(job, "FAILED", "INTERNAL_ERROR", result);
              else await again(job, "INTERNAL_ERROR", retryDelayMs(job.attempts), result);
            }
          }),
        );
      }
      return result;
    },

    async knows(providerMessageId: string): Promise<boolean> {
      return (await prisma.agentJob.count({ where: { providerMessageId } })) > 0;
    },

    /** Delivery receipts move forward only. */
    async recordStatus(input: { providerMessageId: string; status: DeliveryStatus; at: Date }): Promise<boolean> {
      const from = input.status === "DELIVERED" ? (["SENT"] as const) : (["SENT", "DELIVERED"] as const);
      return (await prisma.agentJob.updateMany({ where: { providerMessageId: input.providerMessageId, delivery: { in: [...from] } }, data: { delivery: input.status } })).count > 0;
    },
  };
}

export type AgentQueue = ReturnType<typeof createAgentQueue>;

/** Retention: memory and job records older than 30 days are deleted. */
export async function purgeOldAgentData(prisma: PrismaClient, now: Date = new Date()): Promise<{ turns: number; jobs: number }> {
  await prisma.whatsAppOwnerDraft.deleteMany({ where: { expiresAt: { lt: now } } });
  // A confirmation nobody answered: it can no longer be used, so it need not keep the number it was about.
  await prisma.$executeRaw`UPDATE whatsapp_owner_actions SET params = params - 'phone' WHERE params ? 'phone' AND expires_at < ${now}::timestamptz`;
  const before = new Date(now.getTime() - AGENT_RETENTION_DAYS * 86_400_000);
  const turns = await prisma.conversationTurn.deleteMany({ where: { createdAt: { lt: before } } });
  const jobs = await prisma.agentJob.deleteMany({ where: { createdAt: { lt: before } } });
  return { turns: turns.count, jobs: jobs.count };
}
