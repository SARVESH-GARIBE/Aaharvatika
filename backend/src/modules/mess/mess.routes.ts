import {
  addMemberRequestSchema,
  changeMemberRoleRequestSchema,
  createMessRequestSchema,
  listMembersQuerySchema,
  memberParamsSchema,
  PERMISSIONS,
  reactivateMemberRequestSchema,
  setMessCityRequestSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor, MessService } from "./mess.service.js";

function actorOf(req: Request): Actor {
  return { userId: authOf(req).userId, ipAddress: req.ip };
}

/** A malformed member id is treated like a missing one. */
function memberIdOf(req: Request): string {
  const parsed = memberParamsSchema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound("Member not found");
  return parsed.data.memberId;
}

/** These routes configure a mess, so they stay available while it is PENDING approval. */
const SETUP = { allowPending: true } as const;

/**
 * POST   /                              create a mess (creator becomes MESSWALA)  → 201
 * GET    /:messId                       mess details          [mess:view]      → 200
 * PUT    /:messId/city                  { city } (Maharashtra) [menus:manage]    → 200
 * GET    /:messId/members               member list           [members:view]   → 200
 * POST   /:messId/members               add staff (email) or
 *                                       student (phone)       [members:manage] → 201
 * PATCH  /:messId/members/:memberId     change role           [members:manage] → 200
 * POST   /:messId/members/:memberId/deactivate   end access, keep record  [members:manage] → 200
 * POST   /:messId/members/:memberId/reactivate   restore with stated role [members:manage] → 200
 * POST   /:messId/members/:memberId/wrong-number retire a student record  [members:manage] → 200
 */
export function messRouter(prisma: PrismaClient, messService: MessService): Router {
  const router = Router();
  router.use(requireAuth);

  router.post("/", async (req, res) => {
    const input = validate(createMessRequestSchema, req.body);
    res.status(201).json(await messService.createMess(input, actorOf(req)));
  });

  router.get("/:messId", requireMessAccess(prisma, PERMISSIONS.MESS_VIEW, SETUP), async (req, res) => {
    res.json(await messService.getMess(tenantOf(req)));
  });

  router.put("/:messId/city", requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE, SETUP), async (req, res) => {
    const input = validate(setMessCityRequestSchema, req.body);
    res.json(await messService.setCity(tenantOf(req), input, actorOf(req)));
  });

  router.get("/:messId/members", requireMessAccess(prisma, PERMISSIONS.MEMBERS_VIEW, SETUP), async (req, res) => {
    const { includeInactive } = validate(listMembersQuerySchema, req.query);
    res.json(await messService.listMembers(tenantOf(req), includeInactive === "true"));
  });

  router.post("/:messId/members", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE, SETUP), async (req, res) => {
    const input = validate(addMemberRequestSchema, req.body);
    res.status(201).json(await messService.addMember(tenantOf(req), input, actorOf(req)));
  });

  router.patch("/:messId/members/:memberId", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE, SETUP), async (req, res) => {
    const input = validate(changeMemberRoleRequestSchema, req.body);
    res.json(await messService.changeRole(tenantOf(req), memberIdOf(req), input, actorOf(req)));
  });

  // There is deliberately no DELETE: memberships are history.
  router.post("/:messId/members/:memberId/deactivate", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE, SETUP), async (req, res) => {
    res.json(await messService.deactivateMember(tenantOf(req), memberIdOf(req), actorOf(req)));
  });

  router.post("/:messId/members/:memberId/reactivate", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE, SETUP), async (req, res) => {
    const input = validate(reactivateMemberRequestSchema, req.body);
    res.json(await messService.reactivateMember(tenantOf(req), memberIdOf(req), input, actorOf(req)));
  });

  router.post("/:messId/members/:memberId/wrong-number", requireMessAccess(prisma, PERMISSIONS.MEMBERS_MANAGE, SETUP), async (req, res) => {
    res.json(await messService.markWrongNumber(tenantOf(req), memberIdOf(req), actorOf(req)));
  });

  return router;
}
