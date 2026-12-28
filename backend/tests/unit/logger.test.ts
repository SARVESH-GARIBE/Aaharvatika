import { describe, expect, it } from "vitest";
import { SENSITIVE_KEYS } from "../../src/config/logger.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

describe("logger redaction", () => {
  it.each(SENSITIVE_KEYS)("redacts %s at the top level, one level and two levels deep", (key) => {
    const { logger, raw } = createCapturingLogger();
    logger.info({ [key]: "TOP-SECRET-0" }, "top");
    logger.info({ body: { [key]: "TOP-SECRET-1" } }, "one");
    logger.info({ user: { profile: { [key]: "TOP-SECRET-2" } } }, "two");

    expect(raw()).not.toMatch(/TOP-SECRET-\d/);
    expect(raw().match(/\[Redacted\]/g)).toHaveLength(3);
  });

  it("keeps non-sensitive fields", () => {
    const { logger, lines } = createCapturingLogger();
    logger.info({ user: { id: "u1", name: "Asha" } }, "ok");
    expect(lines()[0]).toMatchObject({ user: { id: "u1", name: "Asha" }, service: "aaharvatika-backend" });
  });

  it("writes ISO timestamps", () => {
    const { logger, lines } = createCapturingLogger();
    logger.info("t");
    expect(String(lines()[0]?.["time"])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe("logger redaction of Embedded Signup secrets", () => {
  it("covers the authorization code and the PIN by name", () => {
    expect(SENSITIVE_KEYS).toEqual(expect.arrayContaining(["code", "pin"]));
    const { logger, raw } = createCapturingLogger();
    logger.info({ code: "AUTH-CODE-123", pin: "246810", req: { body: { code: "AUTH-CODE-456", pin: "135790" } } }, "signup");
    expect(raw()).not.toMatch(/AUTH-CODE-\d|246810|135790/);
  });
});
