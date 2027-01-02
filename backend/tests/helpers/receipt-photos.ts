import sharp from "sharp";

/**
 * A synthetic Indian shop receipt drawn to real pixels, and the ways a phone photo of it goes wrong. Real image files
 * for the real OCR engine: nothing here fakes a reading. No real shop, person or number.
 */
export const RECEIPT_LINES = [
  "SHREE GANESH TRADERS",
  "Market Yard, Pune",
  "GSTIN: 27ABCDE1234F1Z0",
  "Date: 12/12/2026   Bill No: 4411",
  "Item            Qty   Rate    Amount",
  "Basmati Rice     25   72.00   1800.00",
  "Toor Dal         10  140.00   1400.00",
  "Sunflower Oil     5  135.00    675.00",
  "Subtotal                      3875.00",
  "CGST 2.5%                       96.88",
  "SGST 2.5%                       96.88",
  "GRAND TOTAL                   4068.76",
];

/** The expected reading of RECEIPT_LINES. */
export const RECEIPT_EXPECTED = { totalPaise: 406876, spentOn: "2026-12-12", taxPaise: 19376, lines: 3 } as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** The upright receipt: black monospaced print on white paper, `width` px wide. */
export async function receiptPng(width = 1000): Promise<Buffer> {
  const size = Math.round(width / 26);
  const lineH = Math.round(size * 1.55);
  const height = lineH * (RECEIPT_LINES.length + 2);
  const text = RECEIPT_LINES.map((l, i) => `<text x="${Math.round(size * 1.2)}" y="${Math.round(lineH * (i + 1.4))}" xml:space="preserve">${esc(l)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fbfbf7"/><g font-family="DejaVu Sans Mono, Liberation Mono, monospace" font-size="${size}" fill="#161616">${text}</g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** A phone photo: the receipt lies on a darker desk, slightly tilted, soft, unevenly lit, saved as a JPEG. */
export async function phonePhoto(options: { tilt?: number; brightness?: number; blur?: number; quality?: number; long?: number } = {}): Promise<Buffer> {
  const { tilt = 6, brightness = 1, blur = 0.8, quality = 78, long = 3000 } = options;
  const paper = await receiptPng(Math.round(long * 0.62));
  const meta = await sharp(paper).metadata();
  const tilted = await sharp(paper).rotate(tilt, { background: "#3a3128" }).png().toBuffer();
  const tm = await sharp(tilted).metadata();
  const W = Math.round(long * 0.8);
  const H = long;
  const desk = await sharp({ create: { width: W, height: H, channels: 3, background: "#4a3d30" } }).png().toBuffer();
  let img = sharp(desk).composite([{ input: tilted, left: Math.round((W - (tm.width ?? meta.width ?? 0)) / 2), top: Math.round(H * 0.08) }]);
  img = sharp(await img.png().toBuffer());
  if (blur > 0.3) img = img.blur(blur);
  img = img.modulate({ brightness });
  return img.jpeg({ quality }).toBuffer();
}

/** The same receipt stored sideways with an EXIF "rotate me" flag, as phones do in portrait. */
export async function exifRotated(): Promise<Buffer> {
  const upright = await receiptPng(1100);
  return sharp(upright).rotate(270).withMetadata({ orientation: 6 }).jpeg({ quality: 85 }).toBuffer();
}

/** The receipt turned a quarter (or half) turn in the pixels themselves: a screenshot, a scan, a gallery copy. */
export async function turnedPixels(degrees: 90 | 180 | 270): Promise<Buffer> {
  return sharp(await receiptPng(1100)).rotate(degrees).jpeg({ quality: 85 }).toBuffer();
}

export async function dim(brightness: number): Promise<Buffer> {
  return sharp(await receiptPng(1100)).modulate({ brightness }).gamma(1.6).jpeg({ quality: 80 }).toBuffer();
}

export async function blurred(sigma: number, width = 1100): Promise<Buffer> {
  return sharp(await receiptPng(width)).blur(sigma).jpeg({ quality: 80 }).toBuffer();
}

export async function small(width: number): Promise<Buffer> {
  return sharp(await receiptPng(1100)).resize({ width }).jpeg({ quality: 80 }).toBuffer();
}
