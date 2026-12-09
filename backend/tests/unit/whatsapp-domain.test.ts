import { describe, expect, it } from "vitest";
import { canReceiveWhatsApp, isMealEligible, type WhatsAppEligibilityFields } from "../../src/modules/students/eligibility.js";
import {
  formatInviteCode,
  hashInviteCode,
  newInviteCode,
  normalizeInviteCode,
  normalizeSender,
  parseCommand,
  retryDelayMs,
} from "../../src/modules/whatsapp/domain.js";

const student: WhatsAppEligibilityFields = { role: "STUDENT", deactivatedAt: null, wrongNumberAt: null, whatsappConfirmedAt: null, whatsappOptedOutAt: null };
const now = new Date();

describe("eligibility: meals and WhatsApp are separate questions", () => {
  it("a student eats whether or not they opted in to WhatsApp", () => {
    expect(isMealEligible(student)).toBe(true);
    const optedOut: WhatsAppEligibilityFields = { ...student, whatsappOptedOutAt: now };
    expect(isMealEligible(optedOut)).toBe(true);
    expect(isMealEligible({ ...student, deactivatedAt: now })).toBe(false);
    expect(isMealEligible({ ...student, wrongNumberAt: now })).toBe(false);
    expect(isMealEligible({ ...student, role: "KITCHEN_STAFF" })).toBe(false);
  });

  it("WhatsApp needs meal eligibility, a confirmed opt-in and no opt-out", () => {
    expect(canReceiveWhatsApp(student)).toBe(false);
    expect(canReceiveWhatsApp({ ...student, whatsappConfirmedAt: now })).toBe(true);
    expect(canReceiveWhatsApp({ ...student, whatsappConfirmedAt: now, whatsappOptedOutAt: now })).toBe(false);
    expect(canReceiveWhatsApp({ ...student, whatsappConfirmedAt: now, deactivatedAt: now })).toBe(false);
  });
});

describe("opt-in codes", () => {
  it("are 8 characters without look-alikes, normalized from what people type, hashed for storage", () => {
    const codes = new Set(Array.from({ length: 200 }, newInviteCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(formatInviteCode("ABCDEFGH")).toBe("ABCD-EFGH");
    expect(normalizeInviteCode(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(normalizeInviteCode("abcd efgh")).toBe("ABCDEFGH");
    expect(normalizeInviteCode("ABCD-EFG0")).toBeNull(); // 0 is not in the alphabet
    expect(normalizeInviteCode("ABCDEFG")).toBeNull();
    expect(hashInviteCode("ABCDEFGH")).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInviteCode("ABCDEFGH")).not.toBe(hashInviteCode("ABCDEFGJ"));
  });
});

describe("inbound messages", () => {
  it("normalize the sender to E.164 and reject anything else", () => {
    expect(normalizeSender("919876543210")).toBe("+919876543210");
    expect(normalizeSender("+919876543210")).toBe("+919876543210");
    expect(normalizeSender("915876543210")).toBeNull(); // not an Indian mobile number
    expect(normalizeSender("12ab")).toBeNull();
    expect(normalizeSender("")).toBeNull();
  });

  it("recognise JOIN/START <code>, STOP/UNSUBSCRIBE, PASS/QR; everything else is ignored", () => {
    expect(parseCommand("join abcd-efgh")).toEqual({ command: "JOIN", code: "abcd-efgh" });
    expect(parseCommand("  START   ABCD EFGH ")).toEqual({ command: "JOIN", code: "ABCD EFGH" });
    expect(parseCommand("Stop")).toEqual({ command: "STOP" });
    expect(parseCommand("UNSUBSCRIBE")).toEqual({ command: "STOP" });
    expect(parseCommand("pass")).toEqual({ command: "PASS" });
    expect(parseCommand("meal pass")).toEqual({ command: "PASS" });
    expect(parseCommand("join")).toEqual({ command: "OTHER" });
    expect(parseCommand("please stop")).toEqual({ command: "OTHER" });
  });

  it("retry after 30 s, doubling, at most 10 minutes", () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000]);
  });
});
