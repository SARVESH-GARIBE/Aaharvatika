import { markNotificationsReadSchema, notificationQuerySchema, PERMISSIONS } from "@aaharvatika/shared";
import { Router } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { NotificationHub } from "./hub.js";
import { audienceOf, type NotificationService } from "./notification.service.js";

/** Keeps idle proxies from closing the stream; a comment line, not a database read. */
const HEARTBEAT_MS = 25_000;

/**
 * In-app notifications, mounted at /api/v1/messes. Staff of the mess only (messwala and kitchen; `mess:view`), each
 * seeing their own role's notifications.
 *
 * GET  /:messId/notifications?before&limit   newest first, with read state and the unread count → 200
 * POST /:messId/notifications/read { ids } | { all: true }                                     → 200 { unread }
 * GET  /:messId/notifications/stream         Server-Sent Events: `notification` with { id } when one arrives; `cooking`
 *                                            with { mealTypeId } when a meal's cooking status changed (re-read Today);
 *                                            `delivery` with { tripId } when a delivery trip changed (messwala only: re-read the trip);
 *                                            `resync` when the server's listener reconnected (re-read the list).
 *                                            204 when live delivery is not configured (clients refresh on focus).
 *
 * The Kitchen Staff Interface gets the same three at /api/v1/kitchen/notifications… with no mess in the path (the
 * mess comes from the caller's kitchen membership, like every kitchen route).
 */
export function notificationRouter(prisma: PrismaClient, service: NotificationService, hub: NotificationHub | null, scope: "mess" | "kitchen" = "mess"): Router {
  const router = Router();
  router.use(requireAuth);
  const staff = scope === "kitchen" ? requireKitchenMess(prisma, PERMISSIONS.MENUS_VIEW) : requireMessAccess(prisma, PERMISSIONS.MESS_VIEW, { allowPending: true });
  const base = scope === "kitchen" ? "/notifications" : "/:messId/notifications";

  router.get(base, staff, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.list(tenantOf(req), authOf(req).userId, validate(notificationQuerySchema, req.query)));
  });
  router.post(`${base}/read`, staff, async (req, res) => {
    res.json(await service.markRead(tenantOf(req), authOf(req).userId, validate(markNotificationsReadSchema, req.body)));
  });
  router.get(`${base}/stream`, staff, (req, res) => {
    const tenant = tenantOf(req);
    const audience = audienceOf(tenant);
    if (!hub) {
      res.status(204).end();
      return;
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    res.write("retry: 15000\n\n");
    const unsubscribe = hub.subscribe(
      tenant.messId,
      audience,
      // null: the server's listener reconnected and may have missed some; the client re-reads its list.
      (id, kind) =>
        res.write(
          id === null
            ? "event: resync\ndata: {}\n\n"
            : kind === "cooking"
              ? `event: cooking\ndata: ${JSON.stringify({ mealTypeId: id })}\n\n`
              : kind === "delivery"
                ? `event: delivery\ndata: ${JSON.stringify({ tripId: id })}\n\n`
                : `event: notification\ndata: ${JSON.stringify({ id })}\n\n`,
        ),
      () => res.end(),
    );
    const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(beat);
      unsubscribe();
    });
  });
  return router;
}
