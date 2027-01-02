/**
 * Operator check for GOOGLE_VISION_API_KEY: draws a made-up receipt, has Google Vision read it, and says whether the
 * key, the API and billing work and what was read. Nothing is stored; the only photo sent is the drawn one.
 * Usage: GOOGLE_VISION_API_KEY=... npm run ocr:check -w @aaharvatika/backend
 * The key is never printed.
 */
import sharp from "sharp";
import { parseReceipt } from "../modules/expenses/receipt-parser.js";
import { createGoogleVisionOcr, VisionError } from "../modules/expenses/receipt-ocr-google.js";

const key = process.env.GOOGLE_VISION_API_KEY;
if (!key) {
  console.error("Set GOOGLE_VISION_API_KEY in the environment first.");
  process.exit(2);
}
const rows = ["SHREE ANNAPURNA PROVISIONS", "GSTIN 27ABCDE1234F1Z5", "Date: 12/01/2027", "Rice 25 kg        1250.00", "Toor dal 10 kg     1100.00", "Cooking oil 5 l     850.00", "TOTAL             3200.00"];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${120 + rows.length * 70}"><rect width="100%" height="100%" fill="white"/>${rows
  .map((r, i) => `<text x="40" y="${90 + i * 70}" font-family="DejaVu Sans Mono, monospace" font-size="36" fill="black" xml:space="preserve">${r}</text>`)
  .join("")}</svg>`;

try {
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const reading = await createGoogleVisionOcr({ apiKey: key }).recognize(png);
  const draft = parseReceipt(reading.text, []);
  console.log(`Google Vision answered. Confidence ${reading.confidence}/100, ${reading.words?.length ?? 0} words.`);
  console.log(`Read total (paise): ${draft.totalPaise ?? "not found"} (expected 320000). Items: ${draft.lines.length}.`);
  console.log(reading.text);
  process.exit(reading.text.length > 0 ? 0 : 1);
} catch (err) {
  if (err instanceof VisionError) {
    console.error(`Google refused the request: HTTP ${err.httpStatus}${err.googleStatus ? ` ${err.googleStatus}` : ""}.`);
    console.error(
      err.googleStatus === "PERMISSION_DENIED" || err.httpStatus === 403
        ? "Enable the Cloud Vision API and billing on the key's project, and check the key's API restriction allows Cloud Vision API."
        : err.httpStatus === 400
          ? "The key looks invalid (or the request was rejected)."
          : "See the status above.",
    );
  } else console.error("Check failed:", err instanceof Error ? err.message : "unknown error");
  process.exit(1);
}
