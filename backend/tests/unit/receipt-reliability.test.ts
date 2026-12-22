import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { AssistantModel } from "../../src/modules/assistant/gemini.client.js";
import { lineIsReliable, looksLikeName, reliableRead, validGstin } from "../../src/modules/expenses/receipt-checks.js";
import { assessPhoto, rectifyReceipt } from "../../src/modules/expenses/receipt-image.js";
import { parseReceipt, structureWithModel } from "../../src/modules/expenses/receipt-parser.js";
import { draftFromReply } from "../../src/modules/expenses/receipt-vision.js";

/**
 * An unclear receipt must produce BLANK fields and an honest message, never plausible-looking wrong values.
 * The word confidences below are the ones Tesseract actually gave on a synthetic receipt, sharp and blurred.
 */
const w = (text: string, confidence: number) => ({ text, confidence });

describe("GSTIN check character", () => {
  it("accepts real numbers and refuses a single misread character", () => {
    for (const ok of ["27AAPFU0939F1ZV", "07AAGFF2194N1Z1", "27ABCDE1234F1Z0"]) expect(validGstin(ok)).toBe(true);
    expect(validGstin("27AAPFU0939F1ZW")).toBe(false); // last character wrong
    expect(validGstin("27AAPFU0939F1ZY")).toBe(false);
    expect(validGstin("27AAPFU0S39F1ZV")).toBe(false); // a 0 read as S
    expect(validGstin("123")).toBe(false);
  });
});

describe("names that are words, not noise", () => {
  it.each(["Basmati Rice", "7 Up", "LOWE'S", "Cooking 0il", "Toor Dal 2 kg", "Coca-Cola 500ml", "Chana (Black)", "SHREE GANESH TRADERS"])("accepts %j", (name) => expect(looksLikeName(name)).toBe(true));
  it.each(["QQQ RR", "A8c Dd", "Sugar J)", "Cooking ©41", "O41", "~~ ;;", "lI1 |ll", "xz qv", "12 34"])("refuses %j", (name) => expect(looksLikeName(name)).toBe(false));
});

describe("lines the engine was sure of, word by word", () => {
  it("keeps a clean line and refuses any line with a doubtful number", () => {
    expect(lineIsReliable([w("Rice", 95), w("5", 96), w("kg", 95), w("250.00", 95)])).toBe(true);
    // blur: 250.00 was read as 290.00 with confidence 40
    expect(lineIsReliable([w("Rice", 92), w("5", 63), w("hg", 51), w("290.00", 40)])).toBe(false);
    expect(lineIsReliable([w("TOTAL", 96), w("044.24", 33)])).toBe(false);
    expect(lineIsReliable([w("Date", 74), w("12/11/2024", 53)])).toBe(false);
  });
  it("refuses a line of mostly unsure words, but not one slightly unsure word", () => {
    expect(lineIsReliable([w("SHANA", 53), w("KIDANA", 0), w("STORE", 81)])).toBe(false);
    expect(lineIsReliable([w("Cooking", 96), w("Oil", 41), w("1", 89), w("L", 89), w("180.00", 96)])).toBe(true);
  });
  it("leaves a GSTIN-shaped word to its check character, whatever the engine thought of it", () => {
    expect(lineIsReliable([w("GSTIN", 90), w("27ABCDE1234F1Z0", 34)])).toBe(true);
  });
  it("refuses punctuation-only lines and keeps what was dropped apart from what is read", () => {
    expect(lineIsReliable([w("==", 80), w("|", 60)])).toBe(false);
    const read = reliableRead({
      text: "ignored",
      lines: [{ words: [w("TOTAL", 96), w("866.26", 95)] }, { words: [w("Rice", 92), w("5", 63), w("290.00", 40)] }],
    });
    expect(read).toEqual({ text: "TOTAL 866.26", dropped: ["Rice 5 290.00"], gapBefore: [false] });
  });
  it("takes an engine that reports no word detail as it is", () => {
    expect(reliableRead({ text: "Shop\nTotal 10.00" })).toEqual({ text: "Shop\nTotal 10.00", dropped: [], gapBefore: [] });
  });
});

describe("the rules do not turn noise into values", () => {
  it("fills nothing from garbage, and no item from a name that is not words", () => {
    expect(parseReceipt("lI1 |ll  ,, ..\nxQz 4 abc  12\nA8c Dd 55.5\nTotl 1 22")).toMatchObject({ vendor: null, totalPaise: null, lines: [] });
    const shouting = parseReceipt("ABCDEF GH\nWXYZ ST 120\nQQQ RR 45.50\nTOTAL 165.50");
    expect(shouting.lines).toEqual([]); // not "Qqq Rr"
    expect(shouting.unread).toContain("lines");
    // A name with vowels can pass the plausibility check; the word-by-word confidence is what stops those (see above).
    expect(parseReceipt("~~ ;; ::\n..  ..\n")).toMatchObject({ vendor: null, totalPaise: null, lines: [], unread: [] });
  });
  it("leaves the vendor blank when the first line is noise, rather than taking the address below it", () => {
    const d = parseReceipt("xQz vBn\nMarket Yard, Pune\nRice 25 kg 1500.00\nTOTAL 1500.00");
    expect(d.vendor).toBeNull();
    expect(d.unread).toContain("vendor");
    expect(d.totalPaise).toBe(150000);
  });
  it("refuses a GSTIN whose check character is wrong, and says it was not read", () => {
    const d = parseReceipt("Shree Traders\nGSTIN: 27AAPFU0939F1ZW\nTotal 100.00");
    expect(d.gstin).toBeNull();
    expect(d.unread).toContain("gstin");
    expect(parseReceipt("Shree Traders\nGSTIN: 27AAPFU0939F1ZV\nTotal 100.00").gstin).toBe("27AAPFU0939F1ZV");
  });
  it("keeps a decimal-comma amount only when the bill's sums bear it out", () => {
    expect(parseReceipt("Shop\nBrot 3,50\nMilch 1,20\nTOTAL 4,70")).toMatchObject({ totalPaise: 470, unread: [] });
    const d = parseReceipt("Shop\nBrot 3,50\nMilch 1,20\nTOTAL 9,99");
    expect(d.totalPaise).toBeNull();
    expect(d.unread).toContain("totalPaise");
  });
});

describe("a model's structuring is checked against the text it was given", () => {
  const ask = (reply: object, text: string) => structureWithModel({ generate: vi.fn(async () => ({ text: JSON.stringify(reply), inputTokens: 0, outputTokens: 0 })) } as unknown as AssistantModel, text);
  const reply = { vendor: "Sai Dairy", spentOn: "2026-12-01", taxPaise: null, totalPaise: 224000, lines: [{ name: "Milk", quantity: null, unitPricePaise: null, amountPaise: 224000 }] };
  it("keeps what is printed there", async () => {
    expect(await ask(reply, "Sai Dairy\nDate 01/12/2026\nMilk 2240.00\nTotal 2240.00")).toMatchObject({ vendor: "Sai Dairy", spentOn: "2026-12-01", totalPaise: 224000, lines: [{ name: "Milk" }] });
  });
  it("drops what is not: an invented total, item, vendor, date and GSTIN", async () => {
    const d = await ask({ ...reply, vendor: "Other Store", spentOn: "2026-11-30", totalPaise: 999900, gstin: "27AAPFU0939F1ZV", lines: [{ name: "Hammer", quantity: null, unitPricePaise: null, amountPaise: 777700 }] }, "Sai Dairy\nMilk 2240.00\nTotal 2240.00");
    expect(d).toMatchObject({ vendor: null, spentOn: null, totalPaise: null, gstin: null, lines: [] });
  });
});

describe("a model's photo reading", () => {
  const body = { vendor: "Shop", spentOn: "2026-12-01", currency: "INR", total: "100.00", items: [] };
  it("is dropped when the model says it could not read the photo", () => {
    expect(draftFromReply(JSON.stringify({ ...body, legible: false }))).toBeNull();
    expect(draftFromReply(JSON.stringify({ ...body, legible: true }))).toMatchObject({ totalPaise: 10000 });
  });
  it("does not carry an unchecked GSTIN or a name that is not words", () => {
    const d = draftFromReply(JSON.stringify({ ...body, gstin: "27AAPFU0939F1ZW", vendor: "QQQ", items: [{ name: "A8c Dd", amount: "5.00" }, { name: "Milk", amount: "5.00" }] }))!;
    expect(d).toMatchObject({ gstin: null, vendor: null });
    expect(d.lines.map((l) => l.name)).toEqual(["Milk"]);
  });
});

describe("a photo nobody could read is turned away before any reading", () => {
  const stripes = (blur = 0) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="900"><rect width="700" height="900" fill="#fff"/>${Array.from({ length: 24 }, (_, i) => `<rect x="60" y="${60 + i * 34}" width="${300 + (i % 5) * 50}" height="12" fill="#111"/>`).join("")}</svg>`;
    const image = sharp(Buffer.from(svg));
    return (blur ? image.blur(blur) : image).png().toBuffer();
  };
  it("lets a sharp photo through", async () => {
    expect(await assessPhoto(await stripes())).toEqual({ readable: true });
  });
  it("refuses a smeared photo, a blank one, a nearly black one and a tiny one", async () => {
    expect(await assessPhoto(await stripes(12))).toEqual({ readable: false, reason: "blurry" });
    const blank = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#fff" } }).png().toBuffer();
    expect(await assessPhoto(blank)).toEqual({ readable: false, reason: "flat" });
    expect(await assessPhoto(await sharp(await stripes()).linear(0.04, 0).png().toBuffer())).toEqual({ readable: false, reason: "flat" });
    expect(await assessPhoto(await sharp(await stripes()).resize(150, 200).png().toBuffer())).toEqual({ readable: false, reason: "tiny" });
  });
});

describe("what a lost line leaves behind", () => {
  it("remembers where lines were lost", () => {
    const read = reliableRead({ text: "", lines: [{ words: [w("Smudge", 20)] }, { words: [w("Market", 95), w("Yard", 95)] }, { words: [w("Rice", 95), w("5.00", 95)] }] });
    expect(read.gapBefore).toEqual([true, false]);
  });
  it("does not take a vendor from below a lost header line", () => {
    const text = "Market Yard, Pune\nRice 5.00\nTotal 5.00";
    expect(parseReceipt(text, [true, false, false])).toMatchObject({ vendor: null, unread: expect.arrayContaining(["vendor"]) });
    expect(parseReceipt(text, [false, false, false]).vendor).toBe("Market Yard, Pune");
    expect(parseReceipt(text).vendor).toBe("Market Yard, Pune");
  });
  it("never makes an item of a garbled total line, but still allows Grand as a shop name", () => {
    const draft = parseReceipt("Grand Sweets\nGRAND Tora, 406g 76\nRice 5 kg 250.00\nTotal 250.00");
    expect(draft.vendor).toBe("Grand Sweets");
    expect(draft.lines).toHaveLength(1);
    expect(draft.lines[0]!.name).toMatch(/^Rice/);
  });
});

describe("straightening a photographed receipt", () => {
  it("crops the table away and straightens a tilted page", async () => {
    const page = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#ffffff" } })
      .composite([{ input: Buffer.from("<svg width=\"400\" height=\"600\"><rect x=\"40\" y=\"60\" width=\"320\" height=\"6\" fill=\"#000\"/><rect x=\"40\" y=\"300\" width=\"320\" height=\"6\" fill=\"#000\"/></svg>") }])
      .png().toBuffer();
    const onTable = await sharp(page).rotate(12, { background: "#555555" }).extend({ top: 150, bottom: 150, left: 150, right: 150, background: "#555555" }).png().toBuffer();
    const flat = await rectifyReceipt(onTable);
    expect(flat).not.toBeNull();
    const before = await sharp(onTable).metadata();
    const after = await sharp(flat!).metadata();
    expect(after.width! * after.height!).toBeLessThan(before.width! * before.height!);
  });
  it("gives up on a photo with no page in it", async () => {
    const grey = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#777777" } }).png().toBuffer();
    expect(await rectifyReceipt(grey)).toBeNull();
  });
});
