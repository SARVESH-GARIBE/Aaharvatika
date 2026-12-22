import { describe, expect, it } from "vitest";
import { receiptScale } from "./receipt-image";

describe("receipt photo size", () => {
  it("shrinks large photos and leaves the rest for the server", () => {
    expect(receiptScale(3000, 4000)).toBe(0.5);
    expect(receiptScale(1200, 1600)).toBe(1);
    expect(receiptScale(200, 328)).toBe(1);
  });
});
