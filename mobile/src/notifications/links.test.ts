import { screenFor } from "./links";

const ID = "11111111-1111-4111-8111-111111111111";
const owner = { kind: "messwala", messId: "m1" } as const;
const kitchen = { kind: "kitchen" } as const;
const partner = { kind: "partner", messId: "m1" } as const;

describe("notification link → Android screen", () => {
  it("maps every kitchen link, for kitchen staff only", () => {
    expect(screenFor("/kitchen/qr", kitchen)).toBe("/kitchen-station-qr");
    expect(screenFor("/kitchen/menu", kitchen)).toBe("/kitchen-menu");
    expect(screenFor("/kitchen/today", kitchen)).toBe("/kitchen-today");
    expect(screenFor("/kitchen/qr", owner)).toBeNull();
    expect(screenFor("/kitchen/qr", partner)).toBeNull();
  });

  it("maps a trip link for the delivery partner only", () => {
    expect(screenFor(`/trip/${ID}`, partner)).toBe(`/trip/${ID}`);
    expect(screenFor(`/trip/${ID}`, owner)).toBeNull();
    expect(screenFor(`/trip/${ID}`, kitchen)).toBeNull();
    expect(screenFor("/trip/not-a-uuid", partner)).toBeNull();
    expect(screenFor(`/trip/${ID}/../../m/m1/students`, partner)).toBeNull();
  });

  it("maps the Messwala's links for the current mess", () => {
    expect(screenFor(`/m/m1/billing/accounts/${ID}`, owner)).toBe(`/billing/account/${ID}`);
    expect(screenFor(`/m/m1/billing/cycles/${ID}`, owner)).toBe(`/billing/cycles/${ID}`);
    expect(screenFor(`/m/m1/students/${ID}`, owner)).toBe(`/students/${ID}`);
    expect(screenFor("/m/m1/students", owner)).toBe("/students");
    expect(screenFor("/m/m1/menus/publications/abc", owner)).toBe("/menu");
    expect(screenFor("/m/m1/shortages", owner)).toBe("/shortages");
  });

  it("never follows another mess's link, a web-only page, or a Messwala link for another role", () => {
    expect(screenFor(`/m/other/students/${ID}`, owner)).toBeNull();
    expect(screenFor("/m/m1/meal-requests", owner)).toBeNull();
    expect(screenFor("/m/m1/closures", owner)).toBeNull();
    expect(screenFor("/m/m1/shortages", kitchen)).toBeNull();
    expect(screenFor("/m/m1/shortages", partner)).toBeNull();
  });

  it("ignores missing, empty, malformed and unknown links", () => {
    for (const bad of [null, undefined, "", "   ", "kitchen/qr", "//evil.example", "https://evil.example/kitchen/qr", "/kitchen/qr?x=1", "/kitchen/qr/", "/unknown", "/m/m1", "/m/m1/", `/m/m1/students/${ID}/extra`, "x".repeat(400)]) {
      for (const scope of [owner, kitchen, partner]) expect(screenFor(bad as string | null, scope)).toBeNull();
    }
  });
});
