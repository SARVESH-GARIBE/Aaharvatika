import AsyncStorage from "@react-native-async-storage/async-storage";
import { batteryGuidance } from "./battery-guidance";
import { acknowledgeDisclosure, DISCLOSURE, DISCLOSURE_SECTIONS, hasSeenDisclosure, needsDisclosure } from "./disclosure";

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("the location explanation", () => {
  it("covers why, when, who, when it stops, and how to stop it", () => {
    expect(DISCLOSURE_SECTIONS.map((x) => x.heading)).toEqual(["Why background location", "When it is collected", "Who can see it", "When it stops", "How to stop it"]);
    expect(DISCLOSURE.why).toMatch(/screen is off|background/i);
    expect(DISCLOSURE.when).toMatch(/between 'Start trip' and 'End trip'/);
    expect(DISCLOSURE.who).toMatch(/owner/i);
    expect(DISCLOSURE.who).toMatch(/never shown to other/i);
    expect(DISCLOSURE.stops).toMatch(/end the trip/i);
    expect(DISCLOSURE.how).toMatch(/Stop sharing/);
  });
});

describe("when it is shown", () => {
  const none = { foreground: false, background: false };
  it("is shown to someone who has not seen it and has not allowed background location", () => {
    expect(needsDisclosure(false, none)).toBe(true);
    expect(needsDisclosure(false, { foreground: true, background: false })).toBe(true);
  });
  it("is not repeated for someone who agreed, or who already allowed location all the time", () => {
    expect(needsDisclosure(true, none)).toBe(false);
    expect(needsDisclosure(false, { foreground: true, background: true })).toBe(false);
  });
  it("is remembered per account, so another partner on the same phone sees it too", async () => {
    expect(await hasSeenDisclosure("a")).toBe(false);
    await acknowledgeDisclosure("a");
    expect(await hasSeenDisclosure("a")).toBe(true);
    expect(await hasSeenDisclosure("b")).toBe(false);
  });
});

describe("battery guidance", () => {
  it("gives Xiaomi-family phones their own steps first, then the general ones", () => {
    for (const maker of ["Xiaomi", "Redmi", "POCO"]) {
      const g = batteryGuidance(maker);
      expect(g.steps[0]).toMatch(/Autostart/);
      expect(g.steps.join(" ")).toMatch(/Unrestricted/);
    }
  });
  it("covers OPPO, realme, vivo, OnePlus and Samsung", () => {
    expect(batteryGuidance("OPPO").steps[0]).toMatch(/background activity/i);
    expect(batteryGuidance("realme").steps[0]).toMatch(/background activity/i);
    expect(batteryGuidance("vivo").steps[0]).toMatch(/Background power/);
    expect(batteryGuidance("OnePlus").steps[0]).toMatch(/optimis/i);
    expect(batteryGuidance("samsung").steps[0]).toMatch(/Sleeping apps/);
  });
  it("falls back to the general steps for an unknown or unreadable maker", () => {
    expect(batteryGuidance("Acme").steps).toHaveLength(5);
    expect(batteryGuidance(null).steps[0]).toMatch(/Settings, then Apps/);
  });
});
