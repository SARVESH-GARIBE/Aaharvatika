import { ROLE_PERMISSIONS, type Permission } from "@aaharvatika/shared";
import type { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { whatsAppEligibleWhere } from "../students/eligibility.js";
import { loadOwnerAccesses, loadStaffAccess, type OwnerAccess, type StaffAccess } from "../whatsapp/owner-info.js";
import type { Draft } from "./owner-tools/drafts.js";
import type { Principal } from "./sender-context.js";

/**
 * The only way an assistant reaches data. A language model chooses a tool name and arguments; it never chooses who the
 * caller is. Every call is checked here, whatever the model was told or talked into:
 *
 *  - the tool must belong to the caller's role, and the role must hold its permission;
 *  - arguments are parsed strictly, and no tool may even declare a mess, user, member or phone argument;
 *  - the membership is read from the database again, so a removal or an opt-out applies at once.
 */

/** Who is calling, for tools that record a pending request. From the verified link, never from the model. */
export interface ToolCaller {
  userId: string;
  linkId: string;
  /** The mobile number in this message, taken out by the server before the model saw it. */
  contact?: string | null;
  /** The picture this message brought. */
  media?: () => Promise<MediaFile>;
}

export interface MediaFile {
  mimeType: string;
  data: Buffer;
}

/** What a tool answers. The text always says everything; `choices` and `confirm` only add buttons where WhatsApp can show them. */
export interface ToolReply {
  text: string;
  choices?: readonly string[];
  /** The code of the request waiting for a YES. */
  confirm?: string;
}

export interface StudentContext {
  messId: string;
  messName: string;
  memberId: string;
  /** The student's own account: who a confirmed request is recorded as. */
  userId: string;
}

interface ToolBase<S extends z.ZodObject> {
  name: string;
  /** Shown to the model. */
  description: string;
  /** Must be a z.strictObject, so an argument the tool did not declare is refused. */
  input: S;
  /** Prepares a change (and asks for confirmation). Never performs one. */
  writes?: boolean;
  /** Never offered to the model on its own: only while its own unfinished request is open, or by the server. */
  hidden?: boolean;
  /** Arguments that must be the message itself, not the model's wording of it. */
  verbatim?: readonly string[];
  /** The arguments a plain answer to the last question stands for; null when it is not one. */
  answer?: (draft: Draft, text: string) => Record<string, unknown> | null;
}

export type AgentTool<S extends z.ZodObject = z.ZodObject> = ToolBase<S> &
  (
    | { role: "STUDENT"; run: (context: StudentContext, input: z.infer<S>) => Promise<string> }
    | { role: "KITCHEN_STAFF"; permission: Permission; run: (access: StaffAccess, input: z.infer<S>, caller: ToolCaller) => Promise<string> }
    | { role: "MESSWALA"; permission: Permission; run: (access: OwnerAccess, input: z.infer<S>, caller: ToolCaller) => Promise<string | ToolReply> }
  );

export type ToolResult =
  | ({ ok: true } & ToolReply)
  | { ok: false; code: "TOOL_NOT_ALLOWED" | "INVALID_ARGUMENTS" | "ACCESS_ENDED" };

/** Names that would let a caller say who or which mess a call is about. */
const IDENTITY_ARGUMENT = /^(mess|tenant|user|member|student|owner|membership)_?id$|phone/i;

export function createToolGate(prisma: PrismaClient, tools: readonly AgentTool[]) {
  const byName = new Map<string, AgentTool>();
  for (const tool of tools) {
    if (byName.has(tool.name)) throw new Error(`Duplicate tool ${tool.name}`);
    const forbidden = Object.keys(tool.input.shape).find((key) => IDENTITY_ARGUMENT.test(key));
    if (forbidden) throw new Error(`Tool ${tool.name} must not take the identity argument ${forbidden}`);
    byName.set(tool.name, tool);
  }

  const allowed = (tool: AgentTool, principal: Principal) =>
    tool.role === principal.role && (tool.role === "STUDENT" || ROLE_PERMISSIONS[principal.role].includes(tool.permission));

  return {
    /** Whether this name prepares a change. */
    writes: (name: string): boolean => byName.get(name)?.writes === true,

    /** The tool of this name, if this caller may use it. */
    toolFor: (principal: Principal, name: string): AgentTool | null => {
      const tool = byName.get(name);
      return tool && allowed(tool, principal) ? tool : null;
    },

    /** What this caller may be offered. The model is never told about the other role's tools. */
    toolsFor(principal: Principal): readonly AgentTool[] {
      return tools.filter((tool) => !tool.hidden && allowed(tool, principal));
    },

    async execute(principal: Principal, name: string, args: unknown, extra: Pick<ToolCaller, "contact" | "media"> = {}): Promise<ToolResult> {
      const tool = byName.get(name);
      // Unknown and not-yours look the same.
      if (!tool || !allowed(tool, principal)) return { ok: false, code: "TOOL_NOT_ALLOWED" };
      const input = tool.input.safeParse(args ?? {});
      if (!input.success) return { ok: false, code: "INVALID_ARGUMENTS" };

      if (tool.role === "STUDENT") {
        if (principal.role !== "STUDENT") return { ok: false, code: "TOOL_NOT_ALLOWED" };
        const member = await prisma.messMember.findFirst({
          where: { id: principal.membershipId, userId: principal.userId, messId: principal.messId, ...whatsAppEligibleWhere, user: { status: "ACTIVE" }, mess: { status: { not: "SUSPENDED" } } },
          select: { mess: { select: { name: true } } },
        });
        if (!member) return { ok: false, code: "ACCESS_ENDED" };
        return { ok: true, text: await tool.run({ messId: principal.messId, messName: member.mess.name, memberId: principal.membershipId, userId: principal.userId }, input.data) };
      }

      if (tool.role === "KITCHEN_STAFF") {
        if (principal.role !== "KITCHEN_STAFF") return { ok: false, code: "TOOL_NOT_ALLOWED" };
        const linked = await prisma.whatsAppOwnerLink.findFirst({ where: { id: principal.linkId, userId: principal.userId, revokedAt: null }, select: { id: true } });
        const own = linked ? await loadStaffAccess(prisma, principal.userId, principal.messId) : null;
        if (!own || own.membershipId !== principal.membershipId) return { ok: false, code: "ACCESS_ENDED" };
        return { ok: true, text: await tool.run(own, input.data, { userId: principal.userId, linkId: principal.linkId }) };
      }

      if (principal.role !== "MESSWALA") return { ok: false, code: "TOOL_NOT_ALLOWED" };
      const link = await prisma.whatsAppOwnerLink.findFirst({ where: { id: principal.linkId, userId: principal.userId, revokedAt: null }, select: { id: true } });
      const access = link ? (await loadOwnerAccesses(prisma, principal.userId)).find((a) => a.messId === principal.messId) : undefined;
      if (!access || access.membershipId !== principal.membershipId) return { ok: false, code: "ACCESS_ENDED" };
      const answer = await tool.run(access, input.data, { userId: principal.userId, linkId: principal.linkId, ...extra });
      return { ok: true, ...(typeof answer === "string" ? { text: answer } : answer) };
    },
  };
}

export type ToolGate = ReturnType<typeof createToolGate>;
