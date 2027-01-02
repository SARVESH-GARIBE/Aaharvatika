import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTesseractOcr } from "../../src/modules/expenses/receipt-ocr.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import * as P from "../helpers/receipt-photos.js";

/**
 * Real image files through the real route and the real Tesseract engine (nothing in the reading is faked).
 * Simulated phone photos: drawn, tilted, dimmed, blurred and JPEG-compressed with sharp. Not a physical Android test.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let server: World["server"];
let base: string;
beforeAll(async () => {
  w = await buildWorld(prisma);
  server = buildTestApp({ prisma, ocr: createTesseractOcr() }).app as never;
  base = `/api/v1/messes/${w.messA}/expenses`;
}, 60_000);

const scan = async (img: Buffer, mimeType = "image/jpeg") => (await as(server, w.boss).post(`${base}/receipts`, { mimeType, data: img.toString("base64") })).body;
const E = P.RECEIPT_EXPECTED;

describe("receipt photos the way a phone takes them", () => {
  const readable: Array<[string, () => Promise<Buffer>]> = [
    ["a tilted, soft, compressed photo on a desk", () => P.phonePhoto()],
    ["the same, dim", () => P.phonePhoto({ brightness: 0.55 })],
    ["a strongly tilted photo", () => P.phonePhoto({ tilt: 12 })],
    ["a portrait photo stored sideways with an EXIF flag", () => P.exifRotated()],
    ["a page turned a quarter turn in its pixels", () => P.turnedPixels(90)],
    ["a page upside down", () => P.turnedPixels(180)],
  ];
  for (const [name, make] of readable) {
    it(`reads ${name}`, async () => {
      const body = await scan(await make());
      expect(body.status).not.toBe("FAILED");
      expect(body.draft).toMatchObject({ totalPaise: E.totalPaise, spentOn: E.spentOn });
      expect(body.draft.lines).toHaveLength(E.lines);
    }, 120_000);
  }

  const doubtful: Array<[string, () => Promise<Buffer>]> = [
    ["a dim photo", () => P.dim(0.5)],
    ["a slightly blurred photo", () => P.blurred(1.5)],
    ["a small, low-resolution photo", () => P.small(600)],
  ];
  for (const [name, make] of doubtful) {
    it(`keeps what it read from ${name} for review instead of discarding it`, async () => {
      const body = await scan(await make());
      expect(body.status).not.toBe("FAILED");
      expect(body.draft).toMatchObject({ totalPaise: E.totalPaise, spentOn: E.spentOn });
      expect(body.warnings.join(" ")).not.toContain("No information has been added");
      expect(body.receiptId).toBeTruthy(); // the photo itself is kept
    }, 120_000);
  }

  it("still turns away a photo with nothing readable in it", async () => {
    const sharp = (await import("sharp")).default;
    const blank = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const body = await scan(blank);
    expect(body.status).toBe("FAILED");
    expect(body.draft.totalPaise).toBeNull();
  }, 60_000);
});
