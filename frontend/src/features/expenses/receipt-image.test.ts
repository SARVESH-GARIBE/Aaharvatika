import { describe, expect, it } from "vitest";
import { photoProblem, receiptScale } from "./receipt-image";

describe("receipt photo size", () => {
  it("shrinks large photos and leaves the rest for the server", () => {
    expect(receiptScale(3000, 4000)).toBe(0.5);
    expect(receiptScale(1200, 1600)).toBe(1);
    expect(receiptScale(200, 328)).toBe(1);
  });
});

describe("choosing a receipt file", () => {
  it("explains why a file cannot be used before anything is sent", () => {
    expect(photoProblem({ name: "a.jpg", type: "image/jpeg", size: 0 })).toMatch(/empty/);
    expect(photoProblem({ name: "bill.pdf", type: "application/pdf", size: 1000 })).toMatch(/not a photo/);
    expect(photoProblem({ name: "huge.jpg", type: "image/jpeg", size: 50 * 1024 * 1024 })).toMatch(/too large/);
    expect(photoProblem({ name: "IMG_1.HEIC", type: "", size: 3_000_000 })).toBeNull();
    expect(photoProblem({ name: "bill.jpg", type: "image/jpeg", size: 2_000_000 })).toBeNull();
  });
});
