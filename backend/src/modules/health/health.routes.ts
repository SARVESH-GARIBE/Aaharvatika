import { Router } from "express";
import type { DatabaseHealthCheck } from "./health.service.js";

/**
 * GET /live  — is the process running? No dependencies checked. Used to decide
 *              whether to restart the process.
 * GET /ready — can it serve traffic? Checks the database. Returns 503 when a
 *              dependency is down, so a load balancer can stop routing to it.
 * Responses reveal only up/down, never error details or connection info.
 */
export function healthRouter(checkDatabase: DatabaseHealthCheck): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/live", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  router.get("/ready", async (_req, res) => {
    const database = await checkDatabase();
    const ready = database === "up";
    res.status(ready ? 200 : 503).json({
      status: ready ? "ok" : "unavailable",
      checks: { database },
    });
  });

  return router;
}
