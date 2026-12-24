import { resolveApiBase } from "./config";

describe("resolveApiBase", () => {
  it("prefers the env value and trims trailing slashes", () => {
    expect(resolveApiBase(" https://api.x.com/api/v1/ ", "http://192.168.1.5:4000/api/v1", true)).toBe("https://api.x.com/api/v1");
  });
  it("falls back to the Metro host in dev", () => {
    expect(resolveApiBase(undefined, "http://192.168.1.5:4000/api/v1", true)).toBe("http://192.168.1.5:4000/api/v1");
  });
  it("throws outside dev without config", () => {
    expect(() => resolveApiBase(undefined, "http://192.168.1.5:4000/api/v1", false)).toThrow(/not configured/);
  });
});
