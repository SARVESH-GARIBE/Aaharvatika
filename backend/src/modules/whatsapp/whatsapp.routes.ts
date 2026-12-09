import { listWhatsAppMessagesQuerySchema, PERMISSIONS, recordWhatsAppOptOutSchema, studentParamsSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { WhatsAppService } from "./whatsapp.service.js";

function studentIdOf(req: Request): string {
  const parsed = studentParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Student not found");
  return parsed.data.studentId;
}

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Mounted at /api/v1/messes. MESSWALA only (students:view / students:manage; kitchen staff hold neither), ACTIVE
 * messes only. No phone number, code hash or pass token is ever returned.
 *
 * GET  /:messId/students/:studentId/whatsapp                 state, consent history, recent messages  [view]   → 200
 * POST /:messId/students/:studentId/whatsapp/invite          new one-time opt-in code (shown once)    [manage] → 201
 * POST /:messId/students/:studentId/whatsapp/invite/revoke   revoke the live code                     [manage] → 200
 * POST /:messId/students/:studentId/whatsapp/opt-out         { confirm: true } record the student's opt-out [manage] → 200
 * GET  /:messId/whatsapp/messages?status=&limit=             delivery list and 7-day summary          [view]   → 200
 *
 * There is no inbound webhook route yet: it needs the provider's signature verification and Meta credentials.
 */
export function whatsappRouter(prisma: PrismaClient, service: WhatsAppService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);

  router.get("/:messId/whatsapp/messages", view, async (req, res) => {
    res.json(await service.messages(tenantOf(req), validate(listWhatsAppMessagesQuerySchema, req.query)));
  });

  router.get("/:messId/students/:studentId/whatsapp", view, async (req, res) => {
    res.json(await service.studentStatus(tenantOf(req), studentIdOf(req)));
  });

  router.post("/:messId/students/:studentId/whatsapp/invite", manage, async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(201).json(await service.createInvite(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  router.post("/:messId/students/:studentId/whatsapp/invite/revoke", manage, async (req, res) => {
    res.json(await service.revokeInvite(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  router.post("/:messId/students/:studentId/whatsapp/opt-out", manage, async (req, res) => {
    validate(recordWhatsAppOptOutSchema, req.body);
    res.json(await service.recordOptOut(tenantOf(req), studentIdOf(req), actorOf(req)));
  });

  return router;
}
