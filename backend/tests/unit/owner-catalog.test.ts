import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../../src/config/database.js";
import { contactIn, one, parseDay } from "../../src/modules/agents/owner-tools/kit.js";
import { areaOf, areaOpeners, areaTools, coreTools, OWNER_AREAS, OWNER_CORE } from "../../src/modules/agents/owner-tools/catalog.js";
import { createReadTools } from "../../src/modules/agents/read-tools.js";
import { redact } from "../../src/modules/agents/redact.js";
import { createToolGate } from "../../src/modules/agents/tool-gate.js";

// The tools are only listed here, never run, so no database is needed.
const all = createReadTools({} as PrismaClient);
const owner = all.filter((t) => t.role === "MESSWALA");
const listed = new Set<string>([...OWNER_CORE, ...Object.values(OWNER_AREAS).flatMap((a): readonly string[] => a.tools)]);

describe("the messwala's tool catalogue", () => {
  it("offers every tool somewhere, and lists no tool that does not exist", () => {
    expect(owner.filter((t) => !t.hidden && !listed.has(t.name)).map((t) => t.name)).toEqual([]);
    expect([...listed].filter((n) => !owner.some((t) => t.name === n))).toEqual([]);
    expect(owner.filter((t) => t.hidden).map((t) => t.name).sort()).toEqual(["read_bill_photo", "save_bill"]);
  });

  it("has unique names and no argument that could name a mess, a person's id or a phone", () => {
    expect(() => createToolGate({} as PrismaClient, all)).not.toThrow();
  });

  it("keeps each question to the model small", () => {
    expect(coreTools(owner.filter((t) => !t.hidden)).length + areaOpeners.length).toBeLessThanOrEqual(30);
    for (const area of Object.keys(OWNER_AREAS) as (keyof typeof OWNER_AREAS)[]) expect(areaTools(owner, [area]).length).toBeLessThanOrEqual(20);
    expect(areaOf("open_stock")).toBe("stock");
    expect(areaOf("open_constructor")).toBeNull();
  });
});

describe("days as people say them", () => {
  const friday = "2027-01-01";
  it.each([
    ["today", "2027-01-01"],
    ["Tomorrow", "2027-01-02"],
    ["day after tomorrow", "2027-01-03"],
    ["Friday", "2027-01-01"],
    ["next monday", "2027-01-04"],
    ["15 Jan", "2027-01-15"],
    ["15th January", "2027-01-15"],
    ["Jan 15", "2027-01-15"],
    ["31 dec", "2027-12-31"],
    ["5/2", "2027-02-05"],
    ["2027-03-09", "2027-03-09"],
    ["31 feb", null],
    ["whenever", null],
  ])("%s → %s", (said, date) => expect(parseDay(said, friday)).toBe(date));
  it("looks back when the question is about the past", () => {
    expect(parseDay("31 dec", friday, "past")).toBe("2026-12-31");
    expect(parseDay("monday", friday, "past")).toBe("2026-12-28");
  });
});

describe("phone numbers", () => {
  it("are taken out by the server and hidden from the model", () => {
    expect(contactIn("Add Asha 98765 43210")).toBe("+919876543210");
    expect(contactIn("9876543210 or 9876543211")).toBeNull();
    expect(contactIn("we used 7 kg")).toBeNull();
    expect(redact("Add Asha 98765 43210")).not.toMatch(/\d{5}/);
  });
});

describe("one()", () => {
  const people = [{ n: "Ravi Kumar" }, { n: "Ravi Sharma" }, { n: "Priya" }];
  it("never picks between two", () => {
    expect(one(people, (p) => p.n, "priya", "student")).toEqual({ n: "Priya" });
    expect(() => one(people, (p) => p.n, "ravi", "student")).toThrow(/More than one/);
    expect(() => one(people, (p) => p.n, "Zed", "student")).toThrow(/found no student/);
  });
});
