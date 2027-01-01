import type { Logger } from "pino";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import type { ModelTool, PastExchange, ToolChoice, ToolModel } from "../assistant/gemini.client.js";
import type { OwnerToolOptions } from "./owner-tools/context.js";
import { AGENTS, REPLY_TOOLS, replyDeclarations, type ReplyCode } from "./agent-config.js";
import { createReadTools } from "./read-tools.js";
import { resolveSender, type Principal } from "./sender-context.js";
import { areaOf, areaOpeners, areaTools, coreTools, type OwnerArea } from "./owner-tools/catalog.js";
import { loadDraft, type Draft } from "./owner-tools/drafts.js";
import { contactIn } from "./owner-tools/kit.js";
import { redact } from "./redact.js";
import { createToolGate, type AgentTool, type ToolCaller } from "./tool-gate.js";

/**
 * One free-form message in, one reply out, in two steps the queue can retry separately:
 *
 *   plan    the model is asked which functions fit the message. It sees the fixed prompt, the role's functions, the
 *           person's own earlier messages with the function names chosen then, and this message. One question, or two for
 *           a messwala whose request is outside the everyday functions (owner-tools/catalog.ts).
 *   render  the chosen tools run here, through the gate, and their server-written text is the reply.
 *
 * Nothing a tool returns is ever given to the model, and nothing the model writes is ever shown to a person.
 */
const MAX_MESSAGE = 500;
const MAX_CALLS = 3;
/** WhatsApp takes at most 4096 characters. */
const MAX_REPLY = 4_000;
export const DEFAULT_MODEL_TIMEOUT_MS = 15_000;

/** What to answer with: tools to run, or one fixed reply. Holds no results, so it is safe to queue. */
export type Plan = { kind: "tools"; calls: { name: string; args: unknown }[] } | { kind: "reply"; code: ReplyCode };

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface Rendered {
  text: string;
  /** TOOL: written by the tools from live data. FIXED: a fixed server reply. */
  source: "TOOL" | "FIXED";
  tools: string[];
  /** Offered as buttons where WhatsApp can show them. The text says the same. */
  choices?: readonly string[];
  /** The code of the change waiting for a YES. */
  confirm?: string;
}

export interface AgentReply extends Rendered {
  role: Principal["role"];
  usage: Usage;
}

/** For free text: owner first, then kitchen staff, then student, on the mess whose number was written to. */
export async function principalFor(prisma: PrismaClient, input: { messId: string; phone: string }): Promise<Principal | null> {
  const { owner, staff, student } = await resolveSender(prisma, input);
  return owner ?? staff ?? student;
}

/** The argument shape as the model is told it: types and choices only. The gate still parses strictly. */
export function declare(tool: AgentTool): ModelTool {
  const schema = z.toJSONSchema(tool.input, { io: "input" }) as { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] };
  const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, p]) => [key, { type: p.type ?? "string", ...(p.enum ? { enum: p.enum } : {}) }]));
  return {
    name: tool.name,
    description: tool.description,
    ...(Object.keys(properties).length > 0 ? { parameters: { type: "object", properties, ...(schema.required ? { required: schema.required } : {}) } } : {}),
  };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Model timed out")), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export function createAgent(prisma: PrismaClient, deps: { model: ToolModel | null; tools?: AgentTool[]; billing?: OwnerToolOptions; timeoutMs?: number; logger?: Logger }) {
  const gate = createToolGate(prisma, deps.tools ?? createReadTools(prisma, deps.billing));
  // Only the kind of failure is logged: never the message, the arguments or a reply.
  const warn = (what: string, err?: unknown) => deps.logger?.warn({ reason: err instanceof Error ? err.name : undefined }, what);

  const fixed = (principal: Principal, code: ReplyCode): Rendered => ({ text: AGENTS[principal.role].replies[code], source: "FIXED", tools: [] });

  async function choose(principal: Principal, message: string, history: readonly PastExchange[], tools: readonly ModelTool[], draft: Draft | null) {
    if (!deps.model) throw new Error("No model");
    const { system } = AGENTS[principal.role];
    return withTimeout(
      deps.model.chooseTools({
        // Fixed names only: what was filled in so far stays on this server.
        system: draft?.pending ? `${system}\nThe owner is in the middle of ${draft.tool} and was just asked for "${draft.pending}". If this message answers that, call ${draft.tool} with only what it says. If it is about something else, call the function for that. To stop, call cancel_request.` : system,
        history,
        message: message.slice(0, MAX_MESSAGE),
        tools: [...tools, ...replyDeclarations],
      }),
      deps.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS,
    );
  }

  /** Throws when the model fails or is too slow. */
  async function plan(principal: Principal, message: string, history: readonly PastExchange[] = [], draft: Draft | null = null): Promise<{ plan: Plan; usage: Usage }> {
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    const open = draft && gate.toolFor(principal, draft.tool);
    const answered = open ? open.answer?.(draft, message) : null;
    if (open && answered) return { plan: { kind: "tools", calls: [{ name: open.name, args: answered }] }, usage };

    const seen = new Set<string>();
    const calls: { name: string; args: unknown }[] = [];
    const areas: OwnerArea[] = [];
    let code: ReplyCode | null = null;
    /** Returns false when the message is refused. */
    const take = (choice: ToolChoice): boolean => {
      usage.inputTokens += choice.inputTokens;
      usage.outputTokens += choice.outputTokens;
      for (const call of choice.calls) {
        const reply = Object.hasOwn(REPLY_TOOLS, call.name) ? REPLY_TOOLS[call.name] : undefined;
        if (reply) {
          // A refusal beats any tool named beside it.
          if (reply.code === "refuse") return false;
          code ??= reply.code;
          continue;
        }
        const area = principal.role === "MESSWALA" ? areaOf(call.name) : null;
        if (area) {
          if (!areas.includes(area)) areas.push(area);
          continue;
        }
        let args = call.args ?? {};
        // What is sent to students or kept as a reason is what the owner wrote, not the model's version of it.
        if (open && call.name === open.name && draft.pending && open.verbatim?.includes(draft.pending)) args = { [draft.pending]: message };
        const key = JSON.stringify([call.name, args]);
        if (seen.has(key) || calls.length >= MAX_CALLS) continue;
        seen.add(key);
        calls.push({ name: call.name, args });
      }
      return true;
    };
    const refused = { plan: { kind: "reply" as const, code: "refuse" as const }, usage };

    const mine = gate.toolsFor(principal);
    if (principal.role !== "MESSWALA") {
      if (!take(await choose(principal, message, history, mine.map(declare), null))) return refused;
    } else {
      const first = coreTools(mine);
      if (open && !first.includes(open)) first.push(open);
      if (!take(await choose(principal, message, history, [...first.map(declare), ...areaOpeners], open ? draft : null))) return refused;
      if (areas.length > 0 && calls.length < MAX_CALLS) {
        code = null;
        // Another opener named now leads nowhere: two questions are the most one message may cost.
        if (!take(await choose(principal, message, history, areaTools(mine, areas).map(declare), null))) return refused;
      }
    }
    return { plan: calls.length > 0 ? { kind: "tools", calls } : { kind: "reply", code: code ?? "help" }, usage };
  }

  /** The text for a plan, from live data. Throws when a tool breaks (the caller retries). */
  async function render(principal: Principal, chosen: Plan, extra: Pick<ToolCaller, "contact" | "media"> = {}): Promise<Rendered> {
    if (chosen.kind === "reply") return fixed(principal, chosen.code);
    const answers: string[] = [];
    const tools: string[] = [];
    let asked = false;
    let buttons: Pick<Rendered, "choices" | "confirm"> = {};
    for (const call of chosen.calls) {
      // One change at a time: a second request would replace the first one's confirmation code.
      if (gate.writes(call.name)) {
        if (asked) {
          answers.push("I can prepare one change at a time. Send the next one after you confirm this.");
          continue;
        }
        asked = true;
      }
      const result = await gate.execute(principal, call.name, call.args, extra);
      if (result.ok) {
        answers.push(result.text);
        tools.push(call.name);
        if (result.choices || result.confirm) buttons = { ...(result.choices ? { choices: result.choices } : {}), ...(result.confirm ? { confirm: result.confirm } : {}) };
      } else if (result.code === "ACCESS_ENDED") {
        return fixed(principal, "help");
      } else {
        warn(`Agent tool call refused: ${result.code}`);
      }
    }
    return answers.length > 0 ? { text: answers.join("\n\n").slice(0, MAX_REPLY), source: "TOOL", tools, ...buttons } : fixed(principal, "help");
  }

  return {
    plan,
    render,
    fixed,

    /** Both steps at once, without a queue. null: this number is nobody on this mess. */
    async respond(input: { messId: string; phone: string; text: string }): Promise<AgentReply | null> {
      const principal = await principalFor(prisma, input);
      if (!principal) return null;
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      const done = (r: Rendered): AgentReply => ({ role: principal.role, usage, ...r });
      const message = input.text.trim();
      if (!message) return done(fixed(principal, "help"));
      try {
        const draft = principal.role === "MESSWALA" ? await loadDraft(prisma, principal.linkId, principal.messId, deps.billing?.clock?.() ?? new Date()) : null;
        // A messwala's message never shows the model a phone number; the tools that need it get it from here.
        const planned = await plan(principal, principal.role === "MESSWALA" ? redact(message) : message, [], draft);
        usage = planned.usage;
        return done(await render(principal, planned.plan, { contact: principal.role === "MESSWALA" ? contactIn(message) : null }));
      } catch (err) {
        warn("Agent failed", err);
        return done(fixed(principal, "unavailable"));
      }
    },
  };
}

export type Agent = ReturnType<typeof createAgent>;
