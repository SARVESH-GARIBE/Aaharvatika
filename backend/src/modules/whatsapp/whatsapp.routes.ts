import { listWhatsAppMessagesQuerySchema, PERMISSIONS, recordWhatsAppOptOutSchema, sendWhatsAppReplySchema, studentParamsSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { InboxService } from "./inbox.service.js";
import type { WhatsAppService } from "./whatsapp.service.js";

function studentIdOf(req: Request): string {
  const parsed = studentParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Student not found");
  return parsed.data.studentId;
}

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Mounted at /api/v1/messes. MESSWALA only (students:view / students:manage; kitchen staff hold neither), ACTIVE
 * messes only. No code hash or pass token is ever returned, and no phone number except in the inbox.
 *
 * GET  /:messId/students/:studentId/whatsapp                 state, consent history, recent messages  [view]   → 200
 * POST /:messId/students/:studentId/whatsapp/invite          new one-time opt-in code (shown once)    [manage] → 201
 * POST /:messId/students/:studentId/whatsapp/invite/revoke   revoke the live code                     [manage] → 200
 * POST /:messId/students/:studentId/whatsapp/opt-out         { confirm: true } record the student's opt-out [manage] → 200
 * GET  /:messId/whatsapp/messages?status=&limit=             delivery list and 7-day summary          [view]   → 200
 * GET  /:messId/whatsapp/chats                              inbox: latest message of each person      [view]   → 200
 * GET  /:messId/whatsapp/chats/:messageId                   that person's conversation                [view]   → 200
 * POST /:messId/whatsapp/chats/:messageId/replies           { clientId, text } send a typed reply       [manage] → 200
 *
 * Incoming messages arrive through webhook.ts.
 */
export function whatsappRouter(prisma: PrismaClient, service: WhatsAppService, inbox: InboxService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.STUDENTS_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);

  router.get("/:messId/whatsapp/messages", view, async (req, res) => {
    res.json(await service.messages(tenantOf(req), validate(listWhatsAppMessagesQuerySchema, req.query)));
  });

  router.get("/:messId/whatsapp/chats", view, async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await inbox.chats(tenantOf(req)));
  });

  router.get("/:messId/whatsapp/chats/:messageId", view, async (req, res) => {
    const id = z.uuid().safeParse(req.params["messageId"]);
    if (!id.success) throw AppError.notFound("Chat not found");
    res.set("Cache-Control", "no-store");
    res.json(await inbox.thread(tenantOf(req), id.data));
  });

  router.post("/:messId/whatsapp/chats/:messageId/replies", manage, async (req, res) => {
    const id = z.uuid().safeParse(req.params["messageId"]);
    if (!id.success) throw AppError.notFound("Chat not found");
    res.json(await inbox.reply(tenantOf(req), authOf(req).userId, id.data, validate(sendWhatsAppReplySchema, req.body)));
  });

  router.get("/:messId/students/:studentId/whatsapp", view,async (req, res) => {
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
