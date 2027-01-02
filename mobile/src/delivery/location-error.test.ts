import { describeLocationError } from "./location-error";

describe("describeLocationError", () => {
  it.each([
    ["navigator.permissions API is not available", /cannot share location here/],
    ["Location request timed out", /not find your position in time/],
    ["Location provider is unavailable because system location services are disabled", /switched off/],
    ["User denied Geolocation", /permission is blocked/],
    ["boom", /could not be started/],
  ])("explains %s", (message, pattern) => {
    expect(describeLocationError(new Error(message))).toMatch(pattern);
  });
  it("keeps the technical reason, shortened, and copes with non-errors", () => {
    expect(describeLocationError(new Error("x".repeat(500))).length).toBeLessThan(330);
    expect(describeLocationError(undefined)).toBe("Your location could not be started.");
  });
});
