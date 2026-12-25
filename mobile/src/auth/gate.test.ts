import type { CurrentUserResponse } from "@aaharvatika/shared";
import { accessFor, kitchenMemberships, messwalaMemberships, partnerMemberships } from "./gate";
import { kitchenMe, messwalaMe } from "../test/fake-api";

describe("gate", () => {
  it("signed out", () => expect(accessFor(null)).toBe("signed-out"));
  it("messwala is ok", () => expect(accessFor(messwalaMe as CurrentUserResponse)).toBe("ok"));
  it("kitchen staff gets the kitchen screens", () => expect(accessFor(kitchenMe as CurrentUserResponse)).toBe("kitchen"));
  it("a partner who is also kitchen staff gets the partner screens", () => {
    const both = { ...kitchenMe, memberships: [...kitchenMe.memberships, { messId: "m1", messName: "A", role: "DELIVERY_PARTNER" }] } as CurrentUserResponse;
    expect(accessFor(both)).toBe("partner");
  });
  it("keeps only MESSWALA memberships", () => {
    const me = { ...messwalaMe, memberships: [...messwalaMe.memberships, { messId: "m2", messName: "B", role: "KITCHEN_STAFF" }] } as CurrentUserResponse;
    expect(messwalaMemberships(me).map((m) => m.messId)).toEqual(["m1"]);
  });

  const partner = { user: { id: "u3", email: "p@test.dev", name: "Rider" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "DELIVERY_PARTNER" }] };
  it("a delivery partner gets the partner screens", () => expect(accessFor(partner as CurrentUserResponse)).toBe("partner"));
  it("an owner who is also a partner keeps the Messwala app", () => {
    const both = { ...messwalaMe, memberships: [...messwalaMe.memberships, ...partner.memberships] } as CurrentUserResponse;
    expect(accessFor(both)).toBe("ok");
    expect(partnerMemberships(both)).toHaveLength(1);
  });
  it("keeps only KITCHEN_STAFF memberships", () => expect(kitchenMemberships(kitchenMe as CurrentUserResponse)).toHaveLength(1));
  it("a student is still unsupported", () => {
    const student = { ...partner, memberships: [{ ...partner.memberships[0], role: "STUDENT" }] };
    expect(accessFor(student as CurrentUserResponse)).toBe("unsupported");
  });
});
