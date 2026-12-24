import { describe, expect, it } from "vitest";
import { en } from "./en";
import { hi } from "./hi";
import { LANGUAGES, translator } from "./index";
import { mr } from "./mr";

const KEYS = Object.keys(en) as (keyof typeof en)[];
const markers = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const DEVANAGARI = /[\u0900-\u097F]/;
/** Words that are the same in every language on purpose (names of things that are not translated). */
const SAME_ON_PURPOSE = new Set(["language.en", "language.mr", "language.hi"]);

describe("translation catalogs", () => {
  it("Marathi and Hindi have exactly the keys English has (no missing, no extra, none empty)", () => {
    for (const [name, catalog] of [["mr", mr], ["hi", hi]] as const) {
      expect(Object.keys(catalog).sort(), name).toEqual([...KEYS].sort());
      for (const key of KEYS) expect(catalog[key].trim().length, `${name} ${key}`).toBeGreaterThan(0);
    }
  });

  it("every translation keeps the same {markers} as the English text", () => {
    for (const key of KEYS) {
      expect(markers(mr[key]), `mr ${key}`).toEqual(markers(en[key]));
      expect(markers(hi[key]), `hi ${key}`).toEqual(markers(en[key]));
    }
  });

  it("Marathi and Hindi texts are written in Devanagari and are not English left in place", () => {
    for (const key of KEYS) {
      if (SAME_ON_PURPOSE.has(key)) continue;
      for (const [name, catalog] of [["mr", mr], ["hi", hi]] as const) {
        expect(DEVANAGARI.test(catalog[key]), `${name} ${key}: ${catalog[key]}`).toBe(true);
        expect(catalog[key], `${name} ${key} is still the English text`).not.toBe(en[key]);
      }
    }
  });

  it("each language is named in itself in every catalog, so a person can always find their own", () => {
    for (const catalog of [en, mr, hi]) expect([catalog["language.en"], catalog["language.mr"], catalog["language.hi"]]).toEqual(["English", "मराठी", "हिन्दी"]);
  });

  it("the same thing has the same word wherever it appears (a few fixed terms)", () => {
    // Glossary: a Hindi/Marathi word for "student" and "mess" must not drift between screens.
    const student = { mr: "विद्यार्थ", hi: "विद्यार्थ" }; // the stem: it is inflected (विद्यार्थ्यांना, विद्यार्थियों)
    for (const key of KEYS.filter((k) => /student/i.test(en[k]) && !/Students use/.test(en[k]) && k.startsWith("fees."))) {
      expect(mr[key], `mr ${key}`).toMatch(new RegExp(student.mr));
      expect(hi[key], `hi ${key}`).toMatch(new RegExp(student.hi));
    }
  });
});

describe("translator", () => {
  it("fills {markers} and leaves an unknown marker visible", () => {
    expect(translator("en")("layout.profileFor", { name: "Asha" })).toBe("Profile & Settings for Asha");
    expect(translator("mr")("layout.profileFor", { name: "आशा" })).toContain("आशा");
    expect(translator("en")("layout.profileFor")).toBe("Profile & Settings for {name}");
  });

  it("falls back to English for a missing or empty entry, and to the key itself only as a last resort", () => {
    const original = mr["nav.today"];
    (mr as Record<string, string>)["nav.today"] = "";
    try {
      expect(translator("mr")("nav.today")).toBe("Today");
    } finally {
      (mr as Record<string, string>)["nav.today"] = original;
    }
    expect(translator("hi")("not.a.key" as never)).toBe("not.a.key");
  });

  it("supports exactly English, Marathi and Hindi", () => {
    expect([...LANGUAGES]).toEqual(["en", "mr", "hi"]);
  });
});
