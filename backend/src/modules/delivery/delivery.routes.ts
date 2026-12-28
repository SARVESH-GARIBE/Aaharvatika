import {
  createTripSchema,
  deliveryAddressSchema,
  PERMISSIONS,
  reportDelaySchema,
  stopParamsSchema,
  tripListQuerySchema,
  tripParamsSchema,
  uploadLocationsSchema,
} from "@aaharvatika/shared";
import { Router, type Request, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { RateLimitRule } from "../auth/rate-limits.js";
import type { DeliveryLinksService } from "./delivery-links.service.js";
import type { DeliveryService } from "./delivery.service.js";
import { GPS_LIMITS } from "./limits.js";
import { notifyTripAssigned } from "../whatsapp/driver-notify.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const noStore: RequestHandler = (_req, res, next) => {
  res.set({ "Cache-Control": "no-store" });
  next();
};
const studentIdOf = (req: Request): string => {
  const id = String(req.params["studentId"]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw AppError.notFound("Student not found");
  return id;
};
const tripOf = (req: Request) => validate(tripParamsSchema, req.params).tripId;
const stopOf = (req: Request) => validate(stopParamsSchema, req.params);

/**
 * Mounted at /api/v1/messes. Two separate gates, so no role can use the other's routes:
 *   delivery:manage (MESSWALA)         /:messId/delivery/...         plan trips, watch them, recover
 *   delivery:run    (DELIVERY_PARTNER) /:messId/delivery/my/...      only their own trips
 * The student's address is students:manage (messwala).
 */
export function deliveryRouter(prisma: PrismaClient, service: DeliveryService, links: DeliveryLinksService, options: { locationUploads?: RateLimitRule } = {}): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.DELIVERY_MANAGE);
  const run = requireMessAccess(prisma, PERMISSIONS.DELIVERY_RUN);
  const students = requireMessAccess(prisma, PERMISSIONS.STUDENTS_MANAGE);

  // One partner's phone sends a fix every few seconds, in batches; this stops a stuck or hostile client from flooding the
  // database. Counted per signed-in account (not per IP: a whole team can share one mobile-network address), after the
  // permission check so strangers cannot use up a partner's allowance.
  const uploadLimit = limiter(options.locationUploads ?? { limit: GPS_LIMITS.locationUploadsPerMinute, windowMs: 60_000 }, (req) => `delivery-upload:${req.auth?.userId ?? "none"}`);

  // Student address
  router.get("/:messId/students/:studentId/delivery-address", students, noStore, async (req, res) => {
    res.json(await service.getAddress(tenantOf(req), studentIdOf(req)));
  });
  router.put("/:messId/students/:studentId/delivery-address", students, noStore, async (req, res) => {
    res.json(await service.setAddress(tenantOf(req), studentIdOf(req), validate(deliveryAddressSchema, req.body), actorOf(req)));
  });

  // Partner: their own trips (registered before the generic :tripId routes so "my" is never read as a trip id)
  router.get("/:messId/delivery/my/trips", run, noStore, async (req, res) => {
    res.json(await service.myTrips(tenantOf(req)));
  });
  router.get("/:messId/delivery/my/trips/:tripId", run, noStore, async (req, res) => {
    res.json(await service.myTrip(tenantOf(req), tripOf(req)));
  });
  router.get("/:messId/delivery/my/trips/:tripId/route", run, noStore, async (req, res) => {
    const lat = Number(req.query["lat"]);
    const lng = Number(req.query["lng"]);
    const phone = req.query["lat"] !== undefined && req.query["lng"] !== undefined && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { latitude: lat, longitude: lng } : null;
    res.json(await service.myTripRoute(tenantOf(req), tripOf(req), phone));
  });
  router.post("/:messId/delivery/my/trips/:tripId/start", run, noStore, async (req, res) => {
    res.json(await service.startTrip(tenantOf(req), tripOf(req), actorOf(req)));
  });
  router.post("/:messId/delivery/my/trips/:tripId/end", run, noStore, async (req, res) => {
    res.json(await service.endTrip(tenantOf(req), tripOf(req), actorOf(req)));
  });
  router.post("/:messId/delivery/my/trips/:tripId/locations", run, uploadLimit, noStore, async (req, res) => {
    res.json(await service.uploadLocations(tenantOf(req), tripOf(req), validate(uploadLocationsSchema, req.body)));
  });
  router.post("/:messId/delivery/my/trips/:tripId/stops/:stopId/delivered", run, noStore, async (req, res) => {
    const p = stopOf(req);
    res.json(await service.markDelivered(tenantOf(req), p.tripId, p.stopId, actorOf(req)));
  });
  router.post("/:messId/delivery/my/trips/:tripId/delays", run, noStore, async (req, res) => {
    res.status(201).json(await service.reportDelay(tenantOf(req), tripOf(req), validate(reportDelaySchema, req.body), actorOf(req)));
  });

  // Messwala
  router.get("/:messId/delivery/partners", manage, noStore, async (req, res) => {
    res.json(await service.listPartners(tenantOf(req)));
  });
  router.get("/:messId/delivery/trips", manage, noStore, async (req, res) => {
    res.json(await service.listTrips(tenantOf(req), validate(tripListQuerySchema, req.query)));
  });
  router.post("/:messId/delivery/trips", manage, noStore, async (req, res) => {
    const input = validate(createTripSchema, req.body);
    const trip = await service.createTrip(tenantOf(req), input, actorOf(req));
    // Best effort: telling the partner on WhatsApp must never fail or delay the assignment itself.
    await notifyTripAssigned(prisma, { messId: tenantOf(req).messId, tripId: trip.id, partnerMemberId: input.partnerMemberId, serviceDate: input.serviceDate }).catch(() => undefined);
    res.status(201).json(trip);
  });
  router.get("/:messId/delivery/trips/:tripId", manage, noStore, async (req, res) => {
    res.json(await service.getTrip(tenantOf(req), tripOf(req)));
  });
  router.get("/:messId/delivery/trips/:tripId/route", manage, noStore, async (req, res) => {
    res.json(await service.tripRoute(tenantOf(req), tripOf(req)));
  });
  router.post("/:messId/delivery/trips/:tripId/cancel", manage, noStore, async (req, res) => {
    res.json(await service.cancelTrip(tenantOf(req), tripOf(req), actorOf(req)));
  });
  router.post("/:messId/delivery/trips/:tripId/complete", manage, noStore, async (req, res) => {
    res.json(await service.completeTrip(tenantOf(req), tripOf(req), actorOf(req)));
  });
  router.post("/:messId/delivery/trips/:tripId/reopen", manage, noStore, async (req, res) => {
    res.json(await service.reopenTrip(tenantOf(req), tripOf(req), actorOf(req)));
  });
  router.post("/:messId/delivery/trips/:tripId/stops/:stopId/confirm", manage, noStore, async (req, res) => {
    const p = stopOf(req);
    res.json(await service.confirmStop(tenantOf(req), p.tripId, p.stopId, actorOf(req)));
  });
  router.get("/:messId/delivery/trips/:tripId/delays", manage, noStore, async (req, res) => {
    res.json(await service.listDelays(tenantOf(req), tripOf(req)));
  });

  // Student links: the messwala issues them (shown once) and can withdraw them. Two kinds, two separate routes.
  router.post("/:messId/delivery/trips/:tripId/stops/:stopId/tracking-link", manage, noStore, async (req, res) => {
    const p = stopOf(req);
    res.status(201).json(await links.issueTrackingLink(tenantOf(req), p.tripId, p.stopId, actorOf(req)));
  });
  router.post("/:messId/delivery/trips/:tripId/stops/:stopId/tracking-link/revoke", manage, noStore, async (req, res) => {
    const p = stopOf(req);
    await links.revokeTrackingLink(tenantOf(req), p.tripId, p.stopId, actorOf(req));
    res.status(204).end();
  });
  router.post("/:messId/students/:studentId/delivery-address-link", students, noStore, async (req, res) => {
    res.status(201).json(await links.issueAddressLink(tenantOf(req), studentIdOf(req), actorOf(req)));
  });
  router.post("/:messId/students/:studentId/delivery-address-link/revoke", students, noStore, async (req, res) => {
    await links.revokeAddressLink(tenantOf(req), studentIdOf(req), actorOf(req));
    res.status(204).end();
  });
  return router;
}

const limiter = (rule: RateLimitRule, key?: (req: Request) => string): RequestHandler =>
  rateLimit({
    windowMs: rule.windowMs,
    limit: rule.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    ...(key ? { keyGenerator: key } : {}),
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")),
  });
const privateResponse: RequestHandler = (_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" });
  next();
};

/**
 * PUBLIC, mounted at /api/v1/public/delivery before session handling. The token in the path is the only credential:
 *   GET  /track/:token            status, partner position and approximate ETA when honest   (TRACK link)
 *   POST /track/:token/confirm    "Yes, received"                                            (TRACK link)
 *   GET  /address/:token          the student's own saved address                            (ADDRESS link)
 *   PUT  /address/:token          update it                                                  (ADDRESS link)
 * The two kinds are not interchangeable: a tracking token on /address answers 404, and the reverse.
 */
export function publicDeliveryRouter(links: DeliveryLinksService, limits: { read: RateLimitRule; write: RateLimitRule } = { read: { limit: 120, windowMs: 60_000 }, write: { limit: 30, windowMs: 15 * 60_000 } }): Router {
  const router = Router();
  router.use(privateResponse);
  const read = limiter(limits.read);
  const write = limiter(limits.write);
  router.get("/track/:token", read, async (req, res) => {
    res.json(await links.track(String(req.params["token"])));
  });
  router.post("/track/:token/confirm", write, async (req, res) => {
    res.json(await links.confirmReceipt(String(req.params["token"])));
  });
  router.get("/address/:token", read, async (req, res) => {
    res.json(await links.getAddress(String(req.params["token"])));
  });
  router.put("/address/:token", write, async (req, res) => {
    res.json(await links.updateAddress(String(req.params["token"]), validate(deliveryAddressSchema, req.body)));
  });
  return router;
}
