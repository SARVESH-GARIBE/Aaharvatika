import { describe, expect, it } from "vitest";
import { isStudentOnlyCommand, parseOwnerCommand } from "../../src/modules/whatsapp/owner-intents.js";

const cmd = (t: string) => parseOwnerCommand(t).command;

describe("owner commands: arguments", () => {
  it("LINK carries the code as typed", () => {
    expect(parseOwnerCommand("LINK ABCD-EFGH")).toEqual({ command: "LINK", code: "ABCD-EFGH" });
    expect(parseOwnerCommand("  link   abcd efgh ")).toEqual({ command: "LINK", code: "abcd efgh" });
  });
  it("LINK without a code is not a link", () => {
    expect(cmd("LINK")).toBe("O_OTHER");
    expect(cmd("link   ")).toBe("O_OTHER");
  });
  it("UNLINK and DISCONNECT", () => {
    expect(cmd("unlink")).toBe("UNLINK");
    expect(cmd("Disconnect")).toBe("UNLINK");
    expect(cmd("unlink everything now")).toBe("O_OTHER");
  });
  it("MESS lists, or chooses by number or name", () => {
    expect(parseOwnerCommand("mess")).toEqual({ command: "O_MESS", choice: null });
    expect(parseOwnerCommand("MESS 2")).toEqual({ command: "O_MESS", choice: "2" });
    expect(parseOwnerCommand("switch Annapurna Mess")).toEqual({ command: "O_MESS", choice: "Annapurna Mess" });
  });
  it("STUDENT needs at least two characters and strips symbols", () => {
    expect(parseOwnerCommand("student Ravi")).toEqual({ command: "O_STUDENT", query: "Ravi" });
    expect(parseOwnerCommand("find   Ravi  Kumar!!")).toEqual({ command: "O_STUDENT", query: "Ravi Kumar" });
    expect(cmd("student R")).toBe("O_OTHER");
    expect(cmd("student ;;")).toBe("O_OTHER");
    expect(cmd("student")).toBe("O_OTHER");
  });
  it("a student search never carries SQL-ish or control characters, and is length-limited", () => {
    const q = parseOwnerCommand("student Robert'); DROP TABLE users;--") as { query: string };
    expect(q.query).not.toMatch(/[;()]/);
    const long = parseOwnerCommand(`student ${"a".repeat(500)}`) as { query: string };
    expect(long.query.length).toBeLessThanOrEqual(40);
  });
  it("a phone number is searchable text but is never echoed as a command", () => {
    expect(parseOwnerCommand("student 98765")).toEqual({ command: "O_STUDENT", query: "98765" });
  });
});

describe("owner commands: topics", () => {
  it.each([
    ["today", "O_TODAY"],
    ["summary", "O_TODAY"],
    ["what is today's status", "O_TODAY"],
    ["how many meals collected", "O_TODAY"],
    ["lunch today", "O_TODAY"],
    ["collections", "O_TODAY"],
    ["attendance", "O_ATTEND"],
    ["staff attendance today", "O_ATTEND"],
    ["हजेरी", "O_ATTEND"],
    ["revenue", "O_REVENUE"],
    ["income today", "O_REVENUE"],
    ["payments received", "O_REVENUE"],
    ["kamai", "O_REVENUE"],
    ["dues", "O_DUES"],
    ["pending", "O_DUES"],
    ["baki", "O_DUES"],
    ["बाकी", "O_DUES"],
    ["menu", "O_MENU"],
    ["dinner menu", "O_MENU"],
    ["stock", "O_STOCK"],
    ["low inventory", "O_STOCK"],
    ["help", "O_HELP"],
    ["hi", "O_HELP"],
    ["मदत", "O_HELP"],
  ])("%s → %s", (text, expected) => {
    expect(cmd(text)).toBe(expected);
  });

  it("MENU understands today and tomorrow; nothing else looks ahead", () => {
    expect(parseOwnerCommand("menu")).toEqual({ command: "O_MENU", day: "TODAY" });
    expect(parseOwnerCommand("menu tomorrow")).toEqual({ command: "O_MENU", day: "TOMORROW" });
    expect(parseOwnerCommand("kal menu")).toEqual({ command: "O_MENU", day: "TOMORROW" });
    expect(cmd("revenue tomorrow")).toBe("O_OTHER");
    expect(cmd("menu today tomorrow")).toBe("O_OTHER");
  });

  it("is not guessed: two topics, unknown words, long or empty messages are OTHER", () => {
    for (const t of ["dues revenue", "give me the secret", "stock and menu", "", "   ", "what is the meaning of life in a mess kitchen today ok", "x".repeat(200), "tomorrow"]) {
      expect(cmd(t), t).toBe("O_OTHER");
    }
  });

  it("has no command that changes anything: no verb for a write is understood", () => {
    for (const t of ["delete student ravi", "close lunch", "send message to all", "pay 500", "refund ravi", "publish menu", "add stock rice", "void collection"]) {
      expect(cmd(t), t).toBe("O_OTHER");
    }
  });
});

describe("the student commands stay the students'", () => {
  it.each(["JOIN ABCD-EFGH", "join abcd", "START abcd-efgh", "STOP", "stop", "UNSUBSCRIBE", "PASS", "qr", "meal pass", "band karo", "रोको", "थांबा", "बंद करो", "पास", "मील पास", "क्यूआर"])("%s is not decided here", (t) => {
    expect(isStudentOnlyCommand(t)).toBe(true);
  });
  it.each(["LINK ABCD-EFGH", "today", "dues", "student pass", "stopwatch", "passing"])("%s is not student-only", (t) => {
    expect(isStudentOnlyCommand(t)).toBe(false);
  });
});

describe("owner commands: confirmed actions (Phase 2B)", () => {
  it("parses the shortage list and decisions", () => {
    expect(cmd("shortages")).toBe("O_SHORTAGES");
    expect(parseOwnerCommand("authorize 2")).toEqual({ command: "O_AUTH", n: 2 });
    expect(parseOwnerCommand("Approve")).toEqual({ command: "O_AUTH", n: null });
    expect(parseOwnerCommand("dismiss 1")).toEqual({ command: "O_DISMISS", n: 1 });
    expect(parseOwnerCommand("reject")).toEqual({ command: "O_DISMISS", n: null });
  });
  it("parses stock usage with and without a unit", () => {
    expect(parseOwnerCommand("used 5 kg rice")).toEqual({ command: "O_USED", quantity: "5", unit: "kg", item: "rice" });
    expect(parseOwnerCommand("USED 2.5 basmati rice")).toEqual({ command: "O_USED", quantity: "2.5", unit: null, item: "basmati rice" });
  });
  it("parses YES with a normalised code, a bare YES and NO", () => {
    expect(parseOwnerCommand("yes ab-cd")).toEqual({ command: "O_YES", code: "ABCD" });
    expect(parseOwnerCommand("YES")).toEqual({ command: "O_YES", code: null });
    expect(cmd("no")).toBe("O_NO");
    expect(cmd("cancel")).toBe("O_NO");
  });
  it("does not treat longer sentences as confirmations", () => {
    expect(cmd("yes please do it now")).toBe("O_OTHER");
    expect(cmd("no thanks")).toBe("O_OTHER");
  });
});
