import { ROLE_PERMISSIONS, type Permission } from "@aaharvatika/shared";
import type { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { whatsAppEligibleWhere } from "../students/eligibility.js";
import { loadOwnerAccesses, loadStaffAccess, type OwnerAccess, type StaffAccess } from "../whatsapp/owner-info.js";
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
}

export type AgentTool<S extends z.ZodObject = z.ZodObject> = ToolBase<S> &
  (
    | { role: "STUDENT"; run: (context: StudentContext, input: z.infer<S>) => Promise<string> }
    | { role: "KITCHEN_STAFF"; permission: Permission; run: (access: StaffAccess, input: z.infer<S>, caller: ToolCaller) => Promise<string> }
    | { role: "MESSWALA"; permission: Permission; run: (access: OwnerAccess, input: z.infer<S>, caller: ToolCaller) => Promise<string> }
  );

export type ToolResult =
  | { ok: true; text: string }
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

    /** What this caller may be offered. The model is never told about the other role's tools. */
    toolsFor(principal: Principal): readonly AgentTool[] {
      return tools.filter((tool) => allowed(tool, principal));
    },

    async execute(principal: Principal, name: string, args: unknown): Promise<ToolResult> {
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
      return { ok: true, text: await tool.run(access, input.data, { userId: principal.userId, linkId: principal.linkId }) };
    },
  };
}

export type ToolGate = ReturnType<typeof createToolGate>;
