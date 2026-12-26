import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { asReadableImage, extract } from "../../src/modules/student-import/extract.js";
import type { OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";

/** Phone photos of a student list in WebP (and HEIC) are read like JPEG and PNG. Synthetic pictures only. */
const picture = () =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#fff"/>${Array.from({ length: 14 }, (_, i) => `<rect x="90" y="${160 + i * 34}" width="420" height="12" fill="#000"/>`).join("")}</svg>`));

describe("student list photos", () => {
  it("leaves JPEG and PNG alone and turns WebP into JPEG", async () => {
    const png = await picture().png().toBuffer();
    expect(await asReadableImage(png)).toBe(png);
    const webp = await picture().webp().toBuffer();
    const out = await asReadableImage(webp);
    expect(out[0]).toBe(0xff); // JPEG
    expect(out[1]).toBe(0xd8);
  });

  it("refuses a file that claims to be a photo but is not", async () => {
    const fake = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(40, 1)]);
    await expect(asReadableImage(fake)).rejects.toMatchObject({ statusCode: 400 });
  });

  it("a WebP list photo reaches the reader as an ordinary image and is read by OCR", async () => {
    let seen: Buffer | null = null;
    const ocr: OcrEngine = { recognize: async (image) => ((seen ??= image), { text: "Ravi Kumar 9876500001\nPriya Sharma 9876500002\nAsha Rao 9876500003", confidence: 85 }) };
    const webp = await picture().webp().toBuffer();
    const result = await extract("list.webp", webp, ocr);
    expect(result.method).toBe("ocr");
    expect(seen).not.toBeNull();
  });
});
