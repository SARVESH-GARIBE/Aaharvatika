import { isRealCalendarDate, normalizeIndianPhone, type Permission } from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../../config/database.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { recordAudit } from "../../audit/audit.service.js";
import { readMessToday, type BillingOptions } from "../../billing/billing-tx.js";
import { addDays } from "../../menus/domain/calendar.js";
import { readClock } from "../../menus/menu-tx.js";
import { createMealTypeService } from "../../menus/meal-type.service.js";
import type { Actor } from "../../mess/mess.service.js";
import { newInviteCode } from "../../whatsapp/domain.js";
import { WHATSAPP_OWNER_ACTION_TTL_MINUTES, type OwnerAccess, type OwnerActionKind, type OwnerOperationKind } from "../../whatsapp/owner-info.js";
import type { AgentTool, ToolCaller, ToolReply } from "../tool-gate.js";
import { clearDraft, loadDraft, saveDraft, type DraftValues } from "./drafts.js";

/**
 * What every messwala tool is built from. A READ returns server-written text. A WRITE never writes: it collects the
 * details it needs (asking for what is missing), resolves the target inside the mess, stores one pending action and asks
 * for `YES <code>`. The confirmed action then runs through the same service the dashboard uses.
 * The model supplies words and numbers only; it never supplies an id, a mess, a phone number or a confirmation code.
 */

/** Said to the owner instead of preparing a change. `field`: the detail that is wrong and is asked for again. */
export class Ask extends Error {
  constructor(
    message: string,
    readonly field?: string,
    readonly choices: readonly string[] = [],
  ) {
    super(message);
  }
}

export type Params = Record<string, string>;
export interface Prepared {
  params: Params;
  /** What will happen, in the server's words. Shown when asking and when reporting the result; stored meanwhile. */
  summary: string;
  /** Shown only in the question, never stored (a phone number). */
  shown?: string;
  /** When one tool can lead to two different actions. */
  kind?: OwnerActionKind;
}
/** Runs one confirmed action. "DONE", "DONE:<n>" or a short result code; throws AppError when a service refuses. */
export type Executor = (c: { access: OwnerAccess; params: Params; need: (key: string) => string; actor: Actor; actionId: string }) => Promise<string>;

const MAX_LINES = 12;
export const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);
export const dateLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
export const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
export const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const list = (lines: readonly string[], empty: string, max = MAX_LINES) =>
  lines.length === 0 ? empty : lines.length > max ? [...lines.slice(0, max), `…and ${lines.length - max} more on the dashboard.`].join("\n") : lines.join("\n");
export const toPaise = (amount: number) => Math.round(amount * 100);
export const words = (code: string) => code.replaceAll("_", " ").toLowerCase();
export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export const weekdayName = (n: number) => { const d = WEEKDAYS[n - 1] ?? ""; return d.charAt(0).toUpperCase() + d.slice(1); };
export const maskPhone = (phone: string) => `number ending ${phone.slice(-4)}`;

/** Exactly one match, or a question. Never picks between two. */
export function one<T>(items: readonly T[], nameOf: (item: T) => string, query: string, what: string, options: { describe?: (item: T) => string; field?: string } = {}): T {
  const q = query.trim().toLowerCase();
  const exact = items.filter((i) => nameOf(i).toLowerCase() === q);
  const hits = exact.length > 0 ? exact : items.filter((i) => nameOf(i).toLowerCase().includes(q));
  if (hits.length === 1) return hits[0]!;
  if (hits.length === 0) throw new Ask(`I found no ${what} called "${clean(query)}".`, options.field);
  const names = [...new Set(hits.map(nameOf))];
  throw new Ask(
    `More than one ${what} matches "${clean(query)}":\n${list(hits.map((h) => `• ${clean((options.describe ?? nameOf)(h))}`), "")}\nSend it again with the full name (and amount or date if they look alike), or use the dashboard.`,
    options.field,
    // People with the same name cannot be told apart by a button.
    names.length === hits.length ? names : [],
  );
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A day as people say it → YYYY-MM-DD, or null. A day with no year is the nearest one in the direction asked about. */
export function parseDay(text: string, today: string, direction: "future" | "past" = "future"): string | null {
  const t = text.trim().toLowerCase().replace(/(\d)(?:st|nd|rd|th)\b/g, "$1").replace(/,/g, " ").replace(/\s+/g, " ").replace(/^(?:on|next|this|coming|last) /, "");
  if (/^(?:today|aaj|now)$/.test(t)) return today;
  if (/^(?:tomorrow|tmrw|udya)$/.test(t)) return addDays(today, 1);
  if (/^day after tomorrow$/.test(t)) return addDays(today, 2);
  if (/^yesterday$/.test(t)) return addDays(today, -1);
  const weekday = WEEKDAYS.findIndex((d) => d === t || d.slice(0, 3) === t);
  if (weekday >= 0) {
    const now = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    return direction === "future" ? addDays(today, (weekday - now + 7) % 7) : addDays(today, -((now - weekday + 7) % 7));
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return isRealCalendarDate(t) ? t : null;
  const named = /^(\d{1,2}) ([a-z]{3,9})(?: (\d{4}))?$/.exec(t) ?? (/^([a-z]{3,9}) (\d{1,2})(?: (\d{4}))?$/.exec(t) ? t.replace(/^([a-z]+) (\d+)/, "$2 $1").match(/^(\d{1,2}) ([a-z]{3,9})(?: (\d{4}))?$/) : null);
  const slashed = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(t);
  const m = named ?? slashed;
  if (!m) return null;
  const month = named ? MONTHS.indexOf(m[2]!.slice(0, 3)) + 1 : Number(m[2]);
  if (month < 1 || month > 12) return null;
  const on = (year: number) => `${year}-${String(month).padStart(2, "0")}-${String(Number(m[1])).padStart(2, "0")}`;
  const year = Number(today.slice(0, 4));
  if (m[3]) return isRealCalendarDate(on(Number(m[3]))) ? on(Number(m[3])) : null;
  const near = direction === "future" ? [year, year + 1].map(on).find((d) => d >= today) : [year, year - 1].map(on).find((d) => d <= today);
  return near && isRealCalendarDate(near) ? near : null;
}

/** The one Indian mobile number in a message; null when there is none or more than one. */
export function contactIn(text: string): string | null {
  const found = new Set((text.match(/\+?\d(?:[\s-]?\d){9,13}/g) ?? []).map(normalizeIndianPhone).filter((p): p is string => p !== null));
  return found.size === 1 ? [...found][0]! : null;
}

export const name = z.string().trim().min(2).max(60);
export const amount = z.number().positive().max(10_000_000);
export const none = z.strictObject({});
export const dayText = z.string().trim().min(2).max(30);
export const monthArgs = z.strictObject({ month_number: z.number().int().min(1).max(12).optional(), year: z.number().int().min(2020).max(2100).optional() });
export const DAY_HINT = "day is as they said it: today, tomorrow, monday, 15 jan or YYYY-MM-DD.";

export interface Question {
  text: string;
  choices?: readonly string[];
}
/** One detail a change needs. Asked for, in order, when the message did not give it. */
export interface Step<K extends string = string> {
  key: K;
  ask: string | ((access: OwnerAccess, values: DraftValues) => Promise<string | Question>);
  /** Fixed answers: what is shown, and the value it stands for. */
  choices?: readonly { label: string; value: unknown }[];
  /** amount: a bare number answers it. phone: taken from the message by the server. verbatim: the message itself. */
  kind?: "amount" | "phone" | "verbatim";
  /** Left out when this says no. */
  when?: (access: OwnerAccess, values: DraftValues) => Promise<boolean>;
}

/** What `prepare` gets: what the model gave, with every step's answer present (a step left out by `when` excepted). */
type Complete<S extends z.ZodObject, K extends string> = z.infer<S> & { [P in K]-?: P extends keyof z.infer<S> ? NonNullable<z.infer<S>[P]> : string };

export interface Write<S extends z.ZodObject, K extends string> {
  name: string;
  description: string;
  permission: Permission;
  input: S;
  kind: OwnerOperationKind;
  steps?: readonly Step<K>[];
  /** Offered to the model only while its own draft is open (a scanned bill). */
  hidden?: boolean;
  prepare: (access: OwnerAccess, input: Complete<S, K>, values: DraftValues) => Promise<Prepared>;
}

/** The questions most changes share. */
export const askStudent: Step<"student"> = { key: "student", ask: "Which student? Send their name." };
export const askAmount: Step<"amount"> = { key: "amount", ask: "How much, in rupees?", kind: "amount" };
export const askReason = (why: string): Step<"reason"> => ({ key: "reason", ask: why, kind: "verbatim" });
export const askMeal = (names: (access: OwnerAccess) => Promise<string[]>): Step<"meal"> => ({ key: "meal", ask: async (access) => ({ text: "Which meal?", choices: await names(access) }) });

/** What was last offered as buttons, kept with the draft so that a tapped name is understood without the model. */
const OPTIONS = "_options";

export function createKit(prisma: PrismaClient, options: BillingOptions = {}) {
  const mealTypes = createMealTypeService(prisma, options);
  const now = async () => (await readClock(prisma, "UTC", options)).now;
  const today = async (messId: string) => (await readMessToday(prisma, messId, options)).businessDate;
  const dateFor = async (messId: string, which: "today" | "tomorrow" | "yesterday") => addDays(await today(messId), which === "today" ? 0 : which === "tomorrow" ? 1 : -1);

  /** The day the owner named, or a question. */
  async function onDay(access: OwnerAccess, text: string | undefined, direction: "future" | "past" = "future", field = "day"): Promise<string> {
    const now = await today(access.messId);
    if (text === undefined) return now;
    const date = parseDay(text, now, direction);
    if (!date) throw new Ask(`I did not understand the day "${clean(text)}". Send it like today, tomorrow, Monday or 15 Jan.`, field);
    return date;
  }

  async function monthOf(messId: string, input: z.infer<typeof monthArgs>): Promise<string> {
    const current = (await today(messId)).slice(0, 7);
    if (input.month_number === undefined) return current;
    const mm = String(input.month_number).padStart(2, "0");
    // A month with no year is the latest one that has begun.
    const year = input.year ?? Number(current.slice(0, 4)) - (mm > current.slice(5) ? 1 : 0);
    return `${year}-${mm}`;
  }

  // ── Resolving what the owner named (always inside their own mess) ─────────────────────────────────────

  async function people(messId: string, role: "STUDENT" | "KITCHEN_STAFF" | "DELIVERY_PARTNER", active: boolean | "any" = true) {
    const rows = await prisma.messMember.findMany({
      where: { messId, role, wrongNumberAt: null, ...(active === "any" ? {} : { deactivatedAt: active ? null : { not: null } }) },
      select: { id: true, displayName: true, deactivatedAt: true, user: { select: { name: true } } },
    });
    return rows.map((r) => ({ id: r.id, name: r.displayName ?? r.user.name, active: r.deactivatedAt === null }));
  }
  const student = async (messId: string, query: string, field?: string) => one(await people(messId, "STUDENT"), (p) => p.name, query, "student", { ...(field ? { field } : {}) });
  const staffMember = async (messId: string, query: string, field?: string) => one(await people(messId, "KITCHEN_STAFF"), (p) => p.name, query, "staff member", { ...(field ? { field } : {}) });
  const activeMeals = async (access: OwnerAccess) => (await mealTypes.list(access.tenant, { includeArchived: false })).items;
  const mealType = async (access: OwnerAccess, query: string, field?: string) => one(await activeMeals(access), (t) => t.name, query, "meal", { ...(field ? { field } : {}) });
  const mealNames = async (access: OwnerAccess) => (await activeMeals(access)).map((m) => m.name);

  // ── Answers ───────────────────────────────────────────────────────────────────────────────────────────

  /** A question the server has for the owner, or a refusal a service gave, is an answer, not a failure to retry. */
  function refusal(err: unknown): ToolReply {
    if (err instanceof Ask) return { text: err.message, ...(err.choices.length ? { choices: err.choices } : {}) };
    if (err instanceof z.ZodError) return { text: `That value is not allowed: ${clean(err.issues[0]?.message ?? "check it")}. Nothing was changed.` };
    if (err instanceof AppError && err.statusCode < 500) return { text: `${clean(err.message)}. Nothing was changed.` };
    throw err;
  }

  const read = <S extends z.ZodObject>(toolName: string, permission: Permission, description: string, input: S, run: (access: OwnerAccess, input: z.infer<S>, caller: ToolCaller) => Promise<string | ToolReply>): AgentTool => ({
    role: "MESSWALA",
    permission,
    name: toolName,
    description,
    input,
    run: (access, args, caller) => run(access, args as z.infer<S>, caller).catch(refusal),
  });

  async function propose(caller: ToolCaller, access: OwnerAccess, kind: OwnerActionKind, prepared: Prepared): Promise<ToolReply> {
    const at = await now();
    const code = newInviteCode().slice(0, 4);
    await prisma.$transaction(async (tx) => {
      // One waiting request per number: a new one replaces it.
      await tx.whatsAppOwnerAction.updateMany({ where: { linkId: caller.linkId, consumedAt: null, cancelledAt: null }, data: { cancelledAt: at, result: "SUPERSEDED", code: null } });
      const action = await tx.whatsAppOwnerAction.create({
        data: {
          linkId: caller.linkId,
          userId: caller.userId,
          messId: access.messId,
          kind,
          params: { ...prepared.params, summary: prepared.summary } as Prisma.InputJsonObject,
          code,
          createdAt: at,
          expiresAt: new Date(at.getTime() + WHATSAPP_OWNER_ACTION_TTL_MINUTES * 60_000),
        },
        select: { id: true },
      });
      await clearDraft(tx, caller.linkId, access.messId);
      await recordAudit(tx, { action: "whatsapp.owner_action_requested", actorUserId: caller.userId, messId: access.messId, targetType: "mess", targetId: access.messId, metadata: { actionId: action.id, kind, refused: null } });
    });
    const asked = [prepared.summary, prepared.shown].filter(Boolean).join("\n");
    return { text: `${clean(access.messName)}: please confirm.\n${asked}\n\nReply YES ${code} within ${WHATSAPP_OWNER_ACTION_TTL_MINUTES} minutes, or NO. Nothing has changed yet.`, confirm: code };
  }

  const write = <S extends z.ZodObject, K extends string = never>(w: Write<S, K>): AgentTool => {
    const steps: readonly Step[] = w.steps ?? [];
    return {
      role: "MESSWALA",
      writes: true,
      permission: w.permission,
      name: w.name,
      description: w.description,
      input: w.input,
      ...(w.hidden ? { hidden: true } : {}),
      verbatim: steps.filter((s) => s.kind === "verbatim").map((s) => s.key),
      // A plain answer to the last question needs no language model.
      answer: (draft, text) => {
        const step = steps.find((s) => s.key === draft.pending);
        if (!step) return null;
        const said = text.trim().replace(/[.!]+$/, "").toLowerCase();
        const fixed = step.choices?.find((c) => c.label.toLowerCase() === said || (typeof c.value === "string" && words(c.value) === said));
        if (fixed) return { [step.key]: fixed.value };
        const offered = Array.isArray(draft.values[OPTIONS]) ? (draft.values[OPTIONS] as unknown[]).find((o) => typeof o === "string" && o.toLowerCase() === said) : undefined;
        if (offered !== undefined) return { [step.key]: offered };
        if (step.kind === "phone" && said === "[number]") return {};
        const figure = step.kind === "amount" ? /^(?:₹|rs\.? ?|inr )?\s?(\d[\d,]*(?:\.\d{1,3})?)(?: ?(?:rs|rupees|\/-))?$/.exec(said) : null;
        return figure ? { [step.key]: Number(figure[1]!.replaceAll(",", "")) } : null;
      },
      run: async (access, input, caller) => {
        const at = await now();
        const draft = steps.length ? await loadDraft(prisma, caller.linkId, access.messId, at) : null;
        const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
        const values: DraftValues = { ...(draft?.tool === w.name ? draft.values : {}), ...given };
        delete values[OPTIONS];
        if (caller.contact && steps.some((s) => s.kind === "phone")) values["mobile"] = caller.contact;

        const askFor = async (key: string, q: Question): Promise<ToolReply> => {
          await saveDraft(prisma, caller.linkId, access.messId, { tool: w.name, pending: key, values: { ...values, ...(q.choices?.length ? { [OPTIONS]: q.choices } : {}) } }, at);
          return { text: q.text, ...(q.choices?.length ? { choices: q.choices } : {}) };
        };
        try {
          for (const step of steps) {
            if (values[step.key] !== undefined || (step.when && !(await step.when(access, values)))) continue;
            const asked = typeof step.ask === "string" ? step.ask : await step.ask(access, values);
            const q: Question = typeof asked === "string" ? { text: asked } : asked;
            return await askFor(step.key, { ...q, ...(step.choices && !q.choices ? { choices: step.choices.map((c) => c.label) } : {}) });
          }
          const prepared = await w.prepare(access, values as Complete<S, K>, values);
          return await propose(caller, access, prepared.kind ?? w.kind, prepared);
        } catch (err) {
          // The detail that was wrong is asked for again; everything else said so far is kept.
          const wrong = err instanceof Ask ? err.field : err instanceof z.ZodError && typeof err.issues[0]?.path[0] === "string" ? err.issues[0].path[0] : undefined;
          if (wrong && steps.some((s) => s.key === wrong)) {
            delete values[wrong];
            const reply = refusal(err);
            return askFor(wrong, { text: reply.text, ...(reply.choices ? { choices: reply.choices } : {}) });
          }
          const reply = refusal(err);
          if (draft?.tool === w.name) await clearDraft(prisma, caller.linkId, access.messId, w.name);
          return reply;
        }
      },
    };
  };

  return { prisma, options, now, today, dateFor, onDay, monthOf, people, student, staffMember, activeMeals, mealType, mealNames, mealTypes, read, write };
}

export type Kit = ReturnType<typeof createKit>;
/** One feature's tools and what its confirmed actions do. */
export interface Feature<K extends OwnerOperationKind> {
  tools: AgentTool[];
  execute: Record<K, Executor>;
}
