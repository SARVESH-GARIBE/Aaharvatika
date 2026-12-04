import { LOCK_LEAD_MINUTES } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { LOCK_LEAD_MS, canChangeServiceWindow, isOpen, lockInstant, phaseAt } from "../../src/modules/menus/domain/phase.js";

const at = (iso: string) => new Date(iso);
/** Lunch 12:00–14:30 IST on 2026-12-07 = 06:30Z–09:00Z; the menu locks at 11:30 IST = 06:00Z. */
const lunch = { startsAt: at("2026-12-07T06:30:00.000Z"), endsAt: at("2026-12-07T09:00:00.000Z") };

describe("the 30-minute lock", () => {
  it("is exactly 30 minutes", () => {
    expect(LOCK_LEAD_MINUTES).toBe(30);
    expect(LOCK_LEAD_MS).toBe(1_800_000);
    expect(lockInstant(lunch.startsAt).toISOString()).toBe("2026-12-07T06:00:00.000Z");
  });

  const cases: Array<[string, string, ReturnType<typeof phaseAt>]> = [
    ["long before", "2026-12-06T06:00:00.000Z", "OPEN"],
    ["lock instant − 1 ms", "2026-12-07T05:59:59.999Z", "OPEN"],
    ["lock instant exactly", "2026-12-07T06:00:00.000Z", "LOCKED"],
    ["lock instant + 1 ms", "2026-12-07T06:00:00.001Z", "LOCKED"],
    ["start − 1 ms", "2026-12-07T06:29:59.999Z", "LOCKED"],
    ["start exactly", "2026-12-07T06:30:00.000Z", "IN_SERVICE"],
    ["end − 1 ms", "2026-12-07T08:59:59.999Z", "IN_SERVICE"],
    ["end exactly", "2026-12-07T09:00:00.000Z", "ENDED"],
    ["end + 1 ms", "2026-12-07T09:00:00.001Z", "ENDED"],
    ["next day", "2026-12-08T06:00:00.000Z", "ENDED"],
  ];
  for (const [label, when, expected] of cases) {
    it(`${label} → ${expected}`, () => {
      expect(phaseAt(at(when), lunch)).toBe(expected);
    });
  }

  it("only OPEN permits writes — LOCKED, IN_SERVICE and ENDED all refuse", () => {
    expect(isOpen("OPEN")).toBe(true);
    for (const phase of ["LOCKED", "IN_SERVICE", "ENDED"] as const) expect(isOpen(phase)).toBe(false);
  });

  it("a service starting just after midnight locks on the PREVIOUS calendar day", () => {
    // Service 00:10 IST on 2026-12-08 = 18:40Z on 2026-12-07; lock at 00:10 − 30 min = 23:40 IST = 18:10Z.
    const early = { startsAt: at("2026-12-07T18:40:00Z"), endsAt: at("2026-12-07T19:30:00Z") };
    expect(lockInstant(early.startsAt).toISOString()).toBe("2026-12-07T18:10:00.000Z");
    expect(phaseAt(at("2026-12-07T18:09:59.999Z"), early)).toBe("OPEN");
    expect(phaseAt(at("2026-12-07T18:10:00.000Z"), early)).toBe("LOCKED");
  });

  it("subtracts an absolute 30 minutes, so a daylight-saving change in between does not matter", () => {
    // Start 03:30 local on a spring-forward morning; the lock is 30 real minutes earlier.
    const start = at("2026-03-08T07:30:00Z"); // 03:30 EDT (UTC-4) in New York, after the 02:00→03:00 jump
    expect(lockInstant(start).toISOString()).toBe("2026-03-08T07:00:00.000Z");
  });

  it("is a pure function of its arguments (no clock)", () => {
    const t = at("2026-12-07T06:10:00Z");
    expect(phaseAt(t, lunch)).toBe(phaseAt(t, lunch));
  });
});

describe("service-window change rule", () => {
  const t = at("2026-12-07T05:00:00Z");
  const later = { startsAt: at("2026-12-07T07:30:00Z"), endsAt: at("2026-12-07T10:00:00Z") };

  it("is accepted while both the old and the new lock instants are in the future", () => {
    expect(canChangeServiceWindow({ t, oldWindow: lunch, newWindow: later })).toEqual({ ok: true });
    expect(canChangeServiceWindow({ t, oldWindow: null, newWindow: later })).toEqual({ ok: true });
  });
  it("is refused when the meal is already locked under the CURRENT window (cannot reopen it)", () => {
    const locked = at("2026-12-07T06:00:00Z"); // exactly the lock instant of `lunch`
    expect(canChangeServiceWindow({ t: locked, oldWindow: lunch, newWindow: later })).toEqual({ ok: false, reason: "CURRENT_WINDOW_LOCKED" });
    const inService = at("2026-12-07T07:00:00Z");
    expect(canChangeServiceWindow({ t: inService, oldWindow: lunch, newWindow: later })).toEqual({ ok: false, reason: "CURRENT_WINDOW_LOCKED" });
  });
  it("is refused when the NEW window would already be locked (cannot lock a meal by surprise)", () => {
    const earlier = { startsAt: at("2026-12-07T05:20:00Z"), endsAt: at("2026-12-07T06:00:00Z") }; // locks 04:50Z, before t
    expect(canChangeServiceWindow({ t, oldWindow: lunch, newWindow: earlier })).toEqual({ ok: false, reason: "NEW_WINDOW_LOCKED" });
    expect(canChangeServiceWindow({ t, oldWindow: null, newWindow: earlier })).toEqual({ ok: false, reason: "NEW_WINDOW_LOCKED" });
  });
  it("the boundary is the lock instant itself, not the service start", () => {
    const newLock = lockInstant(later.startsAt); // 07:00Z
    expect(canChangeServiceWindow({ t: new Date(newLock.getTime() - 1), oldWindow: null, newWindow: later }).ok).toBe(true);
    expect(canChangeServiceWindow({ t: newLock, oldWindow: null, newWindow: later }).ok).toBe(false);
  });
});
