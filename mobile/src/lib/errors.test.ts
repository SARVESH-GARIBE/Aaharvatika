import { ApiError } from "../api/client";
import { describeError, isMissingOnServer } from "./errors";

describe("describeError", () => {
  it("says so when the server has no such route (the app is newer than the server)", () => {
    const e = new ApiError(404, "NOT_FOUND", "Route not found", undefined, "req-1");
    expect(isMissingOnServer(e)).toBe(true);
    const d = describeError(e);
    expect(d.message).toMatch(/not available on the server yet/);
    expect(d.requestId).toBe("req-1");
  });

  it("keeps the ordinary wording for a record that does not exist", () => {
    const e = new ApiError(404, "NOT_FOUND", "Mess not found");
    expect(isMissingOnServer(e)).toBe(false);
    expect(describeError(e).message).toBe("That could not be found.");
  });
});
