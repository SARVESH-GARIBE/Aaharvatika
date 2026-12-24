import { describe, expect, it } from "vitest";
import { createOsrmClient, parseOsrmDistance } from "../../src/modules/delivery/osrm.js";

const A = { latitude: 18.5174, longitude: 73.8077 };
const B = { latitude: 18.5074, longitude: 73.8077 };
const ok = (distance: number) => new Response(JSON.stringify({ code: "Ok", routes: [{ distance, duration: 100 }] }), { status: 200 });

describe("OSRM response parser", () => {
  it("reads the first route's metres", () => expect(parseOsrmDistance({ code: "Ok", routes: [{ distance: 1234.5 }] })).toBe(1234.5));
  it.each([null, "x", {}, { code: "NoRoute", routes: [] }, { code: "Ok", routes: [] }, { code: "Ok", routes: [{ distance: "5" }] }, { code: "Ok", routes: [{ distance: -1 }] }, { code: "Ok", routes: [{ distance: NaN }] }])(
    "rejects %j",
    (b) => expect(parseOsrmDistance(b)).toBeNull(),
  );
});

describe("OSRM client", () => {
  it("asks for lng,lat pairs, sends only coordinates, and returns metres", async () => {
    const urls: string[] = [];
    const c = createOsrmClient({ baseUrl: "http://osrm.test/", fetchFn: (async (u: string) => (urls.push(u), ok(1500))) as never });
    expect(await c(A, B)).toBe(1500);
    expect(urls[0]).toBe("http://osrm.test/route/v1/driving/73.8077,18.5174;73.8077,18.5074?overview=false&alternatives=false&steps=false");
  });
  it("caches the same question briefly and re-asks after the window", async () => {
    let t = 0;
    let n = 0;
    const c = createOsrmClient({ baseUrl: "http://o", cacheMs: 1000, now: () => t, fetchFn: (async () => (n++, ok(10))) as never });
    await Promise.all([c(A, B), c(A, B)]);
    expect(n).toBe(1);
    t = 2000;
    await c(A, B);
    expect(n).toBe(2);
  });
  it("returns null on HTTP errors, throws, garbage and does not cache the failure", async () => {
    let mode: "500" | "throw" | "junk" | "ok" = "500";
    const c = createOsrmClient({
      baseUrl: "http://o",
      fetchFn: (async () => {
        if (mode === "throw") throw new Error("boom");
        if (mode === "junk") return new Response("<html>", { status: 200 });
        if (mode === "ok") return ok(77);
        return new Response("no", { status: 500 });
      }) as never,
    });
    for (const m of ["500", "throw", "junk"] as const) {
      mode = m;
      expect(await c(A, B)).toBeNull();
    }
    mode = "ok";
    expect(await c(A, B)).toBe(77);
  });
});
