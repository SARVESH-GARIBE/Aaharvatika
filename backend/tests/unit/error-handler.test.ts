import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorHandler } from "../../src/middleware/error-handler.js";
import { notFoundHandler } from "../../src/middleware/not-found.js";
import { requestLogger } from "../../src/middleware/request-logger.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

/** A minimal app wired exactly like the real one, with routes that fail on purpose. */
function buildApp() {
  const capture = createCapturingLogger();
  const app = express();
  app.use(requestLogger(capture.logger));
  app.use(express.json({ limit: "1kb" }));

  app.get("/app-error", () => {
    throw new AppError(409, "CONFLICT", "Already exists", { field: "email" });
  });
  app.get("/validation-error", () => {
    const result = z.object({ age: z.number() }).safeParse({ age: "secret-value-42" });
    if (!result.success) throw AppError.validation(result.error);
  });
  app.get("/raw-zod-error", () => {
    // Simulates parsing internal data that unexpectedly fails: a bug, not bad input.
    z.object({ total: z.number() }).parse({ total: "internal-secret-77" });
  });
  app.get("/crash", () => {
    throw new Error("connection string postgresql://app:hunter2@db/prod leaked");
  });
  app.get("/async-crash", async () => {
    await Promise.resolve();
    throw new Error("async failure hunter2");
  });
  app.post("/echo", (req, res) => {
    res.json(req.body);
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return { app, ...capture };
}

describe("errorHandler", () => {
  it("returns an AppError's status, code, message and details", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/app-error");

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: "CONFLICT",
        message: "Already exists",
        details: { field: "email" },
        requestId: res.headers["x-request-id"],
      },
    });
  });

  it("returns 400 VALIDATION_ERROR for AppError.validation without echoing submitted values", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/validation-error");

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details).toEqual([{ path: "age", message: expect.any(String) }]);
    expect(JSON.stringify(res.body)).not.toContain("secret-value-42");
  });

  it("treats an unconverted ZodError (internal data) as a 500, not a client error", async () => {
    const { app, raw } = buildApp();
    const res = await request(app).get("/raw-zod-error");

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("internal-secret-77");
    expect(raw()).toContain("Unhandled error");
  });

  it.each(["/crash", "/async-crash"])(
    "hides internal details of unexpected errors (%s) from the client but logs them",
    async (path) => {
      const { app, raw } = buildApp();
      const res = await request(app).get(path);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: { code: "INTERNAL_ERROR", message: "Something went wrong", requestId: res.headers["x-request-id"] },
      });
      expect(JSON.stringify(res.body)).not.toContain("hunter2");
      expect(raw()).toContain("Unhandled error");
    },
  );

  it("returns 400 INVALID_JSON for a malformed JSON body", async () => {
    const { app } = buildApp();
    const res = await request(app).post("/echo").set("Content-Type", "application/json").send('{"name": ');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("returns 413 PAYLOAD_TOO_LARGE for a body over the limit", async () => {
    const { app } = buildApp();
    const res = await request(app).post("/echo").send({ data: "x".repeat(2_000) });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("returns 404 NOT_FOUND in the standard error shape for unknown routes", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: "NOT_FOUND", message: "Route not found" });
  });
});
