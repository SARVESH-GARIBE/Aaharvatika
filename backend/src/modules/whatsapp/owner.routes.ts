import { Router, type Request } from "express";
import { requireAuth } from "../../middleware/authenticate.js";
import { authOf } from "../../shared/http/validate.js";
import type { OwnerService } from "./owner.service.js";

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Mounted at /api/v1/whatsapp/owner-link. The signed-in messwala links THEIR OWN number to THEIR OWN account; the user
 * comes from the session and nothing in the URL or body names a user or a mess. No phone number is ever returned in
 * full, and the code is returned once, never stored in plain text.
 *
 * GET  /          { linked, phoneMasked, linkedAt, lastUsedAt, deliveryEnabled }            → 200
 * POST /code      a new one-time code, 15 minutes, five an hour; 403 unless an active messwala → 201
 * POST /unlink    disconnect the number and withdraw unused codes                           → 200
 */
export function ownerLinkRouter(service: OwnerService): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await service.status(authOf(req).userId));
  });

  router.post("/code", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(201).json(await service.createLinkCode(actorOf(req)));
  });

  router.post("/unlink", async (req, res) => {
    res.json(await service.unlink(actorOf(req)));
  });

  return router;
}
