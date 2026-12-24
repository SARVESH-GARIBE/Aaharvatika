/**
 * Cleaning up a photo or scan of a student register before it is read. Three strategies, tried in order of cost,
 * each producing a new in-memory copy (the uploaded file is never changed or stored):
 *
 *  - "enhanced": upright, scaled to a size the OCR engine reads well, grey, full contrast, straightened, sharpened.
 *    Best for a clean scan or a printed page.
 *  - "clean": "enhanced" plus noise removal, uneven-lighting removal (a shadow or a dim corner is divided out) and an
 *    adaptive black-and-white threshold, which decides each pixel against its own neighbourhood. Best for a dim,
 *    shadowed, grainy or low-contrast photo.
 *  - "rectified": the page is found as the largest pale area, cut out and, if it is tilted or seen at an angle, its
 *    four corners are stretched into a flat rectangle (reusing the receipt rectifier), then cleaned as above. Best for
 *    a photo of a page lying on a desk.
 *
 * Which strategy wins is decided by what is actually read from it (see register-ocr.ts), not by guesswork here.
 */
import sharp from "sharp";
import { estimateSkew, rectifyReceipt } from "../expenses/receipt-image.js";

sharp.cache(false);
sharp.concurrency(1);

const INPUT = { limitInputPixels: 60_000_000, failOn: "error" } as const;
/** The long side the OCR engine reads best at for 9-12 pt printed text: about 300 dpi on A4. */
const TARGET_LONG_SIDE = 2800;
const MAX_UPSCALE = 3;

export type RegisterStrategy = "enhanced" | "clean" | "rectified";

/** Upright (EXIF), on white, scaled to the target size. Small photos are enlarged, huge ones reduced. */
async function upright(photo: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { width = 1, height = 1, orientation = 1 } = await sharp(photo, INPUT).metadata();
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  const scale = Math.min(MAX_UPSCALE, TARGET_LONG_SIDE / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const data = await sharp(photo, INPUT).rotate().flatten({ background: "#fff" }).resize(outW, outH, { kernel: "lanczos3" }).greyscale().raw().toBuffer();
  return { data, width: outW, height: outH };
}

const png = (data: Uint8Array | Buffer, width: number, height: number) => sharp(data, { raw: { width, height, channels: 1 } }).png().toBuffer();

/** The brightness of the page itself, with the writing removed: a very blurred copy, made on a small version for speed. */
async function background(grey: Buffer, width: number, height: number): Promise<Buffer> {
  const sw = Math.max(8, Math.round(width / 8));
  const sh = Math.max(8, Math.round(height / 8));
  // A median first, so thin dark writing does not drag the estimate down, then a wide blur.
  const small = await sharp(grey, { raw: { width, height, channels: 1 } }).resize(sw, sh, { kernel: "cubic" }).median(5).blur(Math.max(2, Math.min(sw, sh) / 20)).raw().toBuffer();
  return sharp(small, { raw: { width: sw, height: sh, channels: 1 } }).resize(width, height, { kernel: "cubic" }).raw().toBuffer();
}

/** Each pixel is compared with the page brightness around it, so a shadow or a dim corner cancels out. */
function flatten(grey: Buffer, bg: Buffer): Buffer {
  const out = Buffer.alloc(grey.length);
  for (let i = 0; i < grey.length; i += 1) out[i] = Math.min(255, Math.round((grey[i]! * 255) / Math.max(1, bg[i]!)));
  return out;
}

/**
 * Local mean threshold on an integral image: a pixel is ink when it is clearly darker than the average of its window.
 * `window` is about the height of a text line, so thin strokes survive and the paper texture does not.
 */
export function adaptiveThreshold(grey: Uint8Array, width: number, height: number, window: number, bias = 0.88): Buffer {
  const w1 = width + 1;
  const integral = new Float64Array(w1 * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += grey[y * width + x]!;
      integral[(y + 1) * w1 + x + 1] = integral[y * w1 + x + 1]! + row;
    }
  }
  const half = Math.max(2, window >> 1);
  const out = Buffer.alloc(grey.length);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width, x + half + 1);
      const sum = integral[y1 * w1 + x1]! - integral[y0 * w1 + x1]! - integral[y1 * w1 + x0]! + integral[y0 * w1 + x0]!;
      const mean = sum / ((x1 - x0) * (y1 - y0));
      out[y * width + x] = grey[y * width + x]! < mean * bias ? 0 : 255;
    }
  }
  return out;
}

/** Straighten by the angle of the text lines (±15°), when the lean is real. */
async function straighten(grey: Buffer, width: number, height: number): Promise<{ data: Buffer; width: number; height: number; degrees: number }> {
  const base = await png(grey, width, height);
  const skew = await estimateSkew(base);
  if (!skew) return { data: grey, width, height, degrees: 0 };
  const { data, info } = await sharp(base).rotate(-skew, { background: "#fff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, degrees: skew };
}

async function enhanced(photo: Buffer): Promise<Buffer> {
  const up = await upright(photo);
  const flat = await straighten(up.data, up.width, up.height);
  return sharp(flat.data, { raw: { width: flat.width, height: flat.height, channels: 1 } }).normalise().sharpen({ sigma: 1 }).png().toBuffer();
}

async function cleaned(photo: Buffer): Promise<Buffer> {
  const up = await upright(photo);
  const flat = await straighten(up.data, up.width, up.height);
  const denoised = await sharp(flat.data, { raw: { width: flat.width, height: flat.height, channels: 1 } }).median(3).raw().toBuffer();
  const even = flatten(denoised, await background(denoised, flat.width, flat.height));
  const stretched = await sharp(even, { raw: { width: flat.width, height: flat.height, channels: 1 } }).normalise().raw().toBuffer();
  // A text line is about 1/60 of the page height; the window is a little over twice that.
  const window = Math.max(15, Math.round(Math.min(flat.width, flat.height) / 28)) | 1;
  return png(adaptiveThreshold(stretched, flat.width, flat.height, window), flat.width, flat.height);
}

async function rectified(photo: Buffer): Promise<Buffer | null> {
  const page = await rectifyReceipt(photo);
  return page ? cleaned(page) : null;
}

/** The copy of this page made by one strategy. Null when the strategy does not apply (no page edges found) or fails: the others still run. */
export async function prepareRegister(photo: Buffer, strategy: RegisterStrategy): Promise<Buffer | null> {
  try {
    if (strategy === "enhanced") return await enhanced(photo);
    if (strategy === "clean") return await cleaned(photo);
    return await rectified(photo);
  } catch {
    return null;
  }
}

/** A quarter-turn of an already prepared copy, for a page photographed sideways or upside down. */
export function quarterTurn(image: Buffer, degrees: 90 | 180 | 270): Promise<Buffer> {
  return sharp(image).rotate(degrees, { background: "#fff" }).png().toBuffer();
}
