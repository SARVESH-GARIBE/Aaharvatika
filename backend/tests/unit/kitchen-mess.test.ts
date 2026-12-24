import { describe, expect, it } from "vitest";
import { decideKitchenMess } from "../../src/middleware/require-kitchen-mess.js";

const row = (o: Partial<Parameters<typeof decideKitchenMess>[0][number]> = {}) => ({ id: "m1", messId: "a", messStatus: "ACTIVE" as const, ...o });

describe("decideKitchenMess (which mess a kitchen request is for)", () => {
  it("one active kitchen membership in an ACTIVE mess → that mess", () => {
    expect(decideKitchenMess([row()])).toEqual({ ok: true, membershipId: "m1", messId: "a" });
  });
  it("none → not found", () => {
    expect(decideKitchenMess([])).toEqual({ ok: false, error: "NOT_FOUND" });
  });
  it("more than one → ambiguous, never a guess (the database allows only one; this is the defensive answer)", () => {
    expect(decideKitchenMess([row(), row({ id: "m2", messId: "b" })])).toEqual({ ok: false, error: "KITCHEN_MESS_AMBIGUOUS" });
  });
  it("a suspended mess is refused; a legacy pending one is served (there is no approval step)", () => {
    expect(decideKitchenMess([row({ messStatus: "SUSPENDED" })])).toEqual({ ok: false, error: "MESS_SUSPENDED" });
    expect(decideKitchenMess([row({ messStatus: "PENDING" })])).toMatchObject({ ok: true });
  });
});
