import { describe, expect, it } from "vitest";
import { describeBalance, formatBps, formatPaise, formatSigned, paiseToInput, parseRupees } from "./money";

describe("money on screen (display only; the server computes every amount)", () => {
  it("formats integer paise as rupees, Indian grouping, never floating point", () => {
    expect(formatPaise(0)).toBe("₹0.00");
    expect(formatPaise(5)).toBe("₹0.05");
    expect(formatPaise(36_175)).toBe("₹361.75");
    expect(formatPaise(12_345_678_90)).toBe("₹1,23,45,678.90");
    expect(formatPaise(-203_226)).toBe("−₹2,032.26");
    expect(formatSigned(2_500)).toBe("+₹25.00");
    expect(formatSigned(-2_275)).toBe("−₹22.75");
    expect(formatPaise(1.5)).toBe("—");
  });

  it("describes a balance: positive = due, negative = credit", () => {
    expect(describeBalance(50_000)).toEqual({ label: "Due", amount: "₹500.00", tone: "due" });
    expect(describeBalance(-20_000)).toEqual({ label: "Credit", amount: "₹200.00", tone: "credit" });
    expect(describeBalance(0)).toMatchObject({ label: "Settled" });
  });

  it("parses typed rupees exactly into paise; refuses zero, junk, three decimals and the server's limit", () => {
    expect(parseRupees("2500")).toBe(250_000);
    expect(parseRupees(" ₹1,500.5 ")).toBe(150_050);
    expect(parseRupees("45.55")).toBe(4_555);
    expect(parseRupees("0.01")).toBe(1);
    expect(parseRupees("0")).toBeNull();
    expect(parseRupees("12.345")).toBeNull();
    expect(parseRupees("-50")).toBeNull();
    expect(parseRupees("abc")).toBeNull();
    expect(parseRupees("10000000001")).toBeNull();
    expect(parseRupees("-50", { signed: true })).toBe(-5_000);
    expect(parseRupees("−0.5", { signed: true })).toBe(-50);
    expect(paiseToInput(150_050)).toBe("1500.50");
  });

  it("basis points as percentages", () => {
    expect(formatBps(5000)).toBe("50%");
    expect(formatBps(10000)).toBe("100%");
    expect(formatBps(1250)).toBe("12.5%");
  });
});
