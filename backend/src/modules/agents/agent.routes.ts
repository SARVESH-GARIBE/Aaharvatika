import { PERMISSIONS, type WhatsAppAgentStatusResponse } from "@aaharvatika/shared";
import { Router } from "express";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import { recordAudit } from "../audit/audit.service.js";
import { AGENT_LIMITS } from "./agent-queue.js";

const body = z.strictObject({ enabled: z.boolean() });

/**
 * The mess's WhatsApp AI agent switch, mounted at /api/v1/messes (never kitchen staff). Off by default; it has an effect
 * only while the server's own switch is on (`available`).
 *
 * GET /:messId/whatsapp-agent               → { enabled, available, limits, today }
 * PUT /:messId/whatsapp-agent { enabled }   → the same
 */
export function agentRouter(prisma: PrismaClient, available: boolean): Router {
  const router = Router();
  router.use(requireAuth);

  async function status(messId: string): Promise<WhatsAppAgentStatusResponse> {
    const day = new Date(new Date().toISOString().slice(0, 10));
    const [mess, messages, tokens] = await Promise.all([
      prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { assistantEnabled: true } }),
      prisma.agentJob.count({ where: { messId, createdAt: { gte: day } } }),
      prisma.assistantUsage.aggregate({ where: { messId, day }, _sum: { inputTokens: true, outputTokens: true } }),
    ]);
    return { enabled: mess.assistantEnabled, available, limits: AGENT_LIMITS, today: { messages, tokens: (tokens._sum.inputTokens ?? 0) + (tokens._sum.outputTokens ?? 0) } };
  }

  router.get("/:messId/whatsapp-agent", requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW), async (req, res) => {
    res.set("Cache-Control", "no-store").json(await status(tenantOf(req).messId));
  });

  router.put("/:messId/whatsapp-agent", requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE), async (req, res) => {
    const { enabled } = validate(body, req.body);
    const { messId } = tenantOf(req);
    await prisma.$transaction(async (tx) => {
      await tx.mess.update({ where: { id: messId }, data: { assistantEnabled: enabled } });
      await recordAudit(tx, { action: "whatsapp.agent_switched", actorUserId: authOf(req).userId, messId, targetType: "mess", targetId: messId, metadata: { enabled }, ipAddress: req.ip });
    });
    res.json(await status(messId));
  });
  return router;
}
