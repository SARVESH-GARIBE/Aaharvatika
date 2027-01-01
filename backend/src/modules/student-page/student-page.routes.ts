import { customizeMealSchema, mealFeedbackQuerySchema, mealFeedbackSchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { requireStudentMess } from "../../middleware/require-student-mess.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { StudentPageService } from "./student-page.service.js";

const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};
const uuid = (value: unknown, what: string) => {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw AppError.notFound(`${what} not found`);
  return parsed.data;
};

/**
 * Mounted at /api/v1/student/messes. The student is always the signed-in person's own membership of :messId.
 *
 * GET    /:messId/meals                 yesterday's to rate, today's and tomorrow's meals, with what may be changed
 * POST   /:messId/meals/customize       a free swap, priced add-ons, a written request → what happened to each
 * DELETE /:messId/meals/changes/:id     takes back one's own change                     → 204
 * PUT    /:messId/meals/feedback        rates a meal                                    → 204
 */
export function studentMealsRouter(prisma: PrismaClient, page: StudentPageService): Router {
  const router = Router();
  router.use(requireAuth);
  const gate = requireStudentMess(prisma);
  const self = (req: Request) => ({ messId: tenantOf(req).messId, memberId: tenantOf(req).membershipId, userId: authOf(req).userId, ipAddress: req.ip });

  router.get("/:messId/meals", gate, noStore, async (req, res) => {
    res.json(await page.meals(self(req)));
  });
  router.post("/:messId/meals/customize", gate, noStore, async (req, res) => {
    res.json(await page.customize(self(req), validate(customizeMealSchema, req.body)));
  });
  router.delete("/:messId/meals/changes/:changeId", gate, async (req, res) => {
    await page.requests.withdraw(self(req), uuid(req.params["changeId"], "Request"));
    res.status(204).end();
  });
  router.put("/:messId/meals/feedback", gate, async (req, res) => {
    await page.rate(self(req), validate(mealFeedbackSchema, req.body));
    res.status(204).end();
  });
  return router;
}

/** Mounted at /api/v1/messes. GET /:messId/meal-feedback?days=7|30|90 [menus:manage] */
export function mealFeedbackRouter(prisma: PrismaClient, page: StudentPageService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/:messId/meal-feedback", requireMessAccess(prisma, PERMISSIONS.MENUS_MANAGE), noStore, async (req, res) => {
    res.json(await page.feedback.list(tenantOf(req), validate(mealFeedbackQuerySchema, req.query).days));
  });
  return router;
}

/** PUBLIC, mounted at /api/v1/public/student-page before session handling. GET /:messId: the mess's name and WhatsApp number. */
export function publicStudentPageRouter(page: StudentPageService): Router {
  const router = Router();
  // A whole hostel can share one address.
  router.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false, handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")) }));
  router.get("/:messId", noStore, async (req, res) => {
    res.set("X-Robots-Tag", "noindex, nofollow").json(await page.publicInfo(uuid(req.params["messId"], "Mess")));
  });
  return router;
}
