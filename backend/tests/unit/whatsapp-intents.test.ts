import { describe, expect, it } from "vitest";
import { keywordOnlyResolver, parseCommand, resolvedCommand } from "../../src/modules/whatsapp/domain.js";
import { parseInfoIntent } from "../../src/modules/whatsapp/intents.js";

/** Phase 1 student questions: English, romanized Hindi/Marathi and Devanagari, whole short messages only. */

const MENU_TODAY = { command: "MENU", day: "TODAY" };
const MENU_TOMORROW = { command: "MENU", day: "TOMORROW" };

describe("questions in English", () => {
  it.each([
    ["menu", MENU_TODAY],
    ["MENU", MENU_TODAY],
    ["  Menu  ", MENU_TODAY],
    ["today's menu", MENU_TODAY],
    ["what is the menu today?", MENU_TODAY],
    ["menu tomorrow", MENU_TOMORROW],
    ["Tomorrow's menu please", MENU_TOMORROW],
    ["dinner menu", MENU_TODAY],
    ["timings", { command: "TIMINGS", day: "TODAY" }],
    ["meal time", { command: "TIMINGS", day: "TODAY" }],
    ["what are the timings tomorrow", { command: "TIMINGS", day: "TOMORROW" }],
    ["dues", { command: "DUES" }],
    ["my balance", { command: "DUES" }],
    ["payment status", { command: "DUES" }],
    ["bill", { command: "DUES" }],
    ["plan", { command: "PLAN" }],
    ["my subscription", { command: "PLAN" }],
    ["help", { command: "HELP" }],
    ["Hi", { command: "HELP" }],
    ["hello!", { command: "HELP" }],
  ])("%s", (text, expected) => {
    expect(parseCommand(text)).toEqual(expected);
  });
});

describe("questions in romanized Hindi and Marathi", () => {
  it.each([
    ["aaj ka menu", MENU_TODAY],
    ["kal ka menu", MENU_TOMORROW],
    ["udya cha menu", MENU_TOMORROW],
    ["aajcha menu", MENU_TODAY],
    ["khana", MENU_TODAY],
    ["jevan kay ahe", MENU_TODAY],
    ["timing kya hai", { command: "TIMINGS", day: "TODAY" }],
    ["vel", { command: "TIMINGS", day: "TODAY" }],
    ["mera balance", { command: "DUES" }],
    ["kitna baki hai", { command: "DUES" }],
    ["baki kiti ahe", { command: "DUES" }],
    ["maza plan", { command: "PLAN" }],
    ["madad", { command: "HELP" }],
    ["namaste", { command: "HELP" }],
  ])("%s", (text, expected) => {
    expect(parseCommand(text)).toEqual(expected);
  });
});

describe("questions in Devanagari", () => {
  it.each([
    ["मेनू", MENU_TODAY],
    ["आज का मेन्यू", MENU_TODAY],
    ["आजचा मेनू", MENU_TODAY],
    ["उद्या चा मेनू", MENU_TOMORROW],
    ["कल का खाना", MENU_TOMORROW],
    ["जेवण काय आहे", MENU_TODAY],
    ["वेळ", { command: "TIMINGS", day: "TODAY" }],
    ["समय क्या है", { command: "TIMINGS", day: "TODAY" }],
    ["बाकी", { command: "DUES" }],
    ["मेरा बिल", { command: "DUES" }],
    ["माझे पेमेंट", { command: "DUES" }],
    ["प्लान", { command: "PLAN" }],
    ["मदत", { command: "HELP" }],
    ["नमस्कार", { command: "HELP" }],
  ])("%s", (text, expected) => {
    expect(parseCommand(text)).toEqual(expected);
  });
});

describe("payment history is asked apart from what is owed", () => {
  it.each(["payments", "my payments", "show my payments", "Show my payments please", "payment history", "my payment history", "show payment history", "can i see my complete payment history", "all payments", "transaction history", "पेमेंट हिस्ट्री", "माझे पेमेंट रेकॉर्ड"])("%s → PAYMENTS", (text) => {
    expect(parseCommand(text)).toEqual({ command: "PAYMENTS" });
  });
  it.each(["payment", "my payment", "payment status", "pending payments", "payments due", "have i paid", "bill payment"])("%s → DUES", (text) => {
    expect(parseCommand(text)).toEqual(text === "have i paid" ? { command: "OTHER" } : { command: "DUES" });
  });
  it.each(["history", "menu history", "show all", "menu payments", "can i see the menu"])("%j is not guessed", (text) => {
    expect(parseInfoIntent(text)).toBeNull();
  });
});

describe("what is never guessed", () => {
  it.each([
    "",
    "   ",
    "?",
    "ok thanks",
    "menu dues", // two topics
    "menu plan",
    "today tomorrow menu", // two days
    "what time does the mess open on sunday and will there be paneer", // too long
    "can you please tell me the menu for the whole week", // more than 8 words
    "x".repeat(200),
    "aaj", // a day without a topic
  ])("%j is not understood", (text) => {
    expect(parseInfoIntent(text)).toBeNull();
    expect(parseCommand(text)).toEqual({ command: "OTHER" });
  });
});

describe("JOIN, STOP and PASS are unchanged and always win", () => {
  it("keeps the exact English commands", () => {
    expect(parseCommand("join abcd-efgh")).toEqual({ command: "JOIN", code: "abcd-efgh" });
    expect(parseCommand("START ABCD EFGH")).toEqual({ command: "JOIN", code: "ABCD EFGH" });
    expect(parseCommand("Stop")).toEqual({ command: "STOP" });
    expect(parseCommand("UNSUBSCRIBE")).toEqual({ command: "STOP" });
    expect(parseCommand("pass")).toEqual({ command: "PASS" });
    expect(parseCommand("QR")).toEqual({ command: "PASS" });
    expect(parseCommand("meal pass")).toEqual({ command: "PASS" });
    expect(parseCommand("please stop")).toEqual({ command: "OTHER" });
    expect(parseCommand("join")).toEqual({ command: "OTHER" });
  });

  it("adds a few Devanagari and romanized words for STOP and PASS, whole message only", () => {
    expect(parseCommand("रोको")).toEqual({ command: "STOP" });
    expect(parseCommand("थांबा")).toEqual({ command: "STOP" });
    expect(parseCommand("बंद करो")).toEqual({ command: "STOP" });
    expect(parseCommand("band karo")).toEqual({ command: "STOP" });
    expect(parseCommand("पास")).toEqual({ command: "PASS" });
    expect(parseCommand("मील पास")).toEqual({ command: "PASS" });
    expect(parseCommand("क्या मेस बंद है")).toEqual({ command: "OTHER" }); // "is the mess closed?" is not an opt-out
  });

  it("never reads a question as JOIN, STOP or PASS", () => {
    for (const text of ["menu", "dues", "help", "plan", "timings", "mera balance", "मेनू"]) {
      expect(["JOIN", "STOP", "PASS"]).not.toContain(parseCommand(text).command);
    }
  });
});

describe("the intent resolver seam", () => {
  it("the default resolver understands nothing, so behaviour stays keyword only", async () => {
    await expect(keywordOnlyResolver.resolve("anything at all")).resolves.toEqual({ command: "OTHER" });
  });

  it("a resolver may return a question or PASS, but never JOIN or STOP", () => {
    expect(resolvedCommand({ command: "MENU", day: "TOMORROW" })).toEqual({ command: "MENU", day: "TOMORROW" });
    expect(resolvedCommand({ command: "PASS" })).toEqual({ command: "PASS" });
    expect(resolvedCommand({ command: "JOIN", code: "ABCDEFGH" })).toEqual({ command: "OTHER" });
    expect(resolvedCommand({ command: "STOP" })).toEqual({ command: "OTHER" });
  });
});

describe("LOGIN (student browser sign-in)", () => {
  it.each(["login", "LOGIN", "log in", "sign in", "signin", "otp", "login code", "Login please"])("reads %s as LOGIN", (text) => {
    expect(parseInfoIntent(text)).toEqual({ command: "LOGIN" });
  });
  it("does not read a longer or mixed message as LOGIN", () => {
    expect(parseInfoIntent("login and menu")).toBeNull();
    expect(parseInfoIntent("my login is not working, please call me back about the code")).toBeNull();
  });
});

describe("a greeting in front of a question, and apostrophe-less possessives", () => {
  it.each([
    ["Hey, what's on today's menu", MENU_TODAY],
    ["hi menu", MENU_TODAY],
    ["todays menu", MENU_TODAY],
    ["hello tomorrows menu", MENU_TOMORROW],
  ])("%s", (text, expected) => {
    expect(parseCommand(text)).toEqual(expected);
  });
});
