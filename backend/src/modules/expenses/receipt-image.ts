/**
 * Receipt photos on the server: what is accepted, what is stored, and the cleaned-up copies that are read.
 * The stored photo is the uploaded one (WebP and HEIC are converted to JPEG, which every screen can show);
 * the cleaned copies are only ever read, never saved.
 */
import heicConvert from "heic-convert";
import sharp from "sharp";
import { EXPENSE_LIMITS } from "@aaharvatika/shared";
import { AppError } from "../../shared/errors/app-error.js";

// One receipt at a time is plenty; keeps memory low on a small server.
sharp.cache(false);
sharp.concurrency(1);

const MAX_SIDE = 8000;
const INPUT = { limitInputPixels: 40_000_000, failOn: "error" } as const;

type Format = "jpeg" | "png" | "webp" | "heic";
const bad = () => new AppError(400, "INVALID_IMAGE", "That is not a readable JPEG, PNG, WebP or HEIC photo");

/** By content, not by the file name or what the client claims. */
function formatOf(data: Buffer): Format | null {
  if (data.length < 16) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (data.toString("latin1", 4, 8) === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(data.toString("latin1", 8, 12))) return "heic";
  return null;
}

async function assertSize(data: Buffer): Promise<void> {
  const { width = 0, height = 0 } = await sharp(data, INPUT).metadata();
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw bad();
}

/** The photo as it will be stored: checked, and decoded once so a broken file is refused here. */
export async function acceptPhoto(data: Buffer, mimeType: string): Promise<{ data: Buffer; mimeType: "image/jpeg" | "image/png" }> {
  const format = formatOf(data);
  const claimed = mimeType === "image/heif" ? "heic" : mimeType.replace("image/", "");
  if (!format || format !== claimed) throw bad();
  try {
    let source = data;
    if (format === "heic") source = Buffer.from(await heicConvert({ buffer: data as never, format: "JPEG", quality: 0.92 }));
    await assertSize(source);
    // stats() reads every pixel, so a truncated file fails now rather than later.
    await sharp(source, INPUT).stats();
    if (format === "jpeg" || format === "png") return { data, mimeType: format === "png" ? "image/png" : "image/jpeg" };
    for (const quality of [90, 75, 60]) {
      const jpeg = await sharp(source, INPUT).rotate().flatten({ background: "#fff" }).resize({ width: 3000, height: 3000, fit: "inside", withoutEnlargement: true }).jpeg({ quality }).toBuffer();
      if (jpeg.length <= EXPENSE_LIMITS.maxImageBytes) return { data: jpeg, mimeType: "image/jpeg" };
    }
    throw new AppError(413, "IMAGE_TOO_LARGE", "The photo is too large");
  } catch (err) {
    throw err instanceof AppError ? err : bad();
  }
}

/** A photo this small cannot hold a legible receipt. */
export const MIN_LONG_SIDE = 300;
/** Below this the picture has almost no light-dark difference: blank, far too dark, or washed out. */
export const MIN_CONTRAST = 6;
/** Below this (variance of the Laplacian at 1000 px) there are almost no edges: text is smeared beyond reading. */
export const MIN_SHARPNESS = 1.5;

export type PhotoVerdict = { readable: true } | { readable: false; reason: "tiny" | "flat" | "blurry" };

/**
 * A cheap look at the photo BEFORE any reading, so a hopeless one is turned away at once rather than read into
 * noise. It is deliberately lenient: only a photo nobody could read is refused here; the doubtful ones are left to
 * the word-by-word checks that follow the reading.
 */
export async function assessPhoto(photo: Buffer): Promise<PhotoVerdict> {
  const { width = 0, height = 0 } = await sharp(photo, INPUT).metadata();
  if (Math.max(width, height) < MIN_LONG_SIDE) return { readable: false, reason: "tiny" };
  const { data, info } = await sharp(photo, INPUT).rotate().flatten({ background: "#fff" }).resize({ width: 1000, height: 1000, fit: "inside" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const n = data.length;
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < n; i += 1) {
    sum += data[i]!;
    sumSquares += data[i]! * data[i]!;
  }
  const contrast = Math.sqrt(Math.max(0, sumSquares / n - (sum / n) ** 2));
  if (contrast < MIN_CONTRAST) return { readable: false, reason: "flat" };
  // Edges: the Laplacian responds to sudden changes; smeared text has almost none.
  const w = info.width;
  let count = 0;
  let total = 0;
  let squares = 0;
  for (let y = 1; y < info.height - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const edge = data[i - 1]! + data[i + 1]! + data[i - w]! + data[i + w]! - 4 * data[i]!;
      total += edge;
      squares += edge * edge;
      count += 1;
    }
  }
  const sharpness = count ? squares / count - (total / count) ** 2 : 0;
  return sharpness < MIN_SHARPNESS ? { readable: false, reason: "blurry" } : { readable: true };
}

/** The copy sent to the model: upright, on white, small enough to stay cheap. */
export function forModel(photo: Buffer): Promise<Buffer> {
  return sharp(photo, INPUT).rotate().flatten({ background: "#fff" }).resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

/**
 * How far the lines of text lean, in degrees clockwise. For each candidate angle the dark pixels are projected onto
 * rows; level text piles up into sharp rows and gaps, which gives the largest sum of squares.
 */
export async function estimateSkew(image: Buffer): Promise<number> {
  const { data, info } = await sharp(image).resize({ width: 600, height: 600, fit: "inside" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const mean = data.reduce((a, v) => a + v, 0) / data.length;
  const dark: number[] = [];
  for (let i = 0; i < data.length; i += info.channels) if (data[i]! < mean - 40) dark.push(i / info.channels);
  if (dark.length < 200) return 0;
  const step = Math.ceil(dark.length / 20_000);
  const rows = new Float64Array(info.width + info.height + 2);
  const score = (degrees: number) => {
    const sin = Math.sin((degrees * Math.PI) / 180);
    const cos = Math.cos((degrees * Math.PI) / 180);
    rows.fill(0);
    for (let k = 0; k < dark.length; k += step) {
      const x = dark[k]! % info.width;
      const y = (dark[k]! - x) / info.width;
      const row = Math.round(y * cos - x * sin) + info.width;
      if (row >= 0 && row < rows.length) rows[row] = rows[row]! + 1;
    }
    return rows.reduce((a, v) => a + v * v, 0);
  };
  const level = score(0);
  let best = { angle: 0, score: level };
  for (let angle = -15; angle <= 15; angle += 0.5) {
    const s = score(angle);
    if (s > best.score) best = { angle, score: s };
  }
  return Math.abs(best.angle) >= 1 && best.score > level * 1.1 ? best.angle : 0;
}

/** The copy the local OCR reads: upright, large enough, grey with full contrast, and straightened. */
export async function forOcr(photo: Buffer): Promise<Buffer> {
  const { width = 1, height = 1, orientation = 1 } = await sharp(photo, INPUT).metadata();
  const long = Math.max(width, height);
  const scale = long < 1600 ? Math.min(4, 1600 / long) : Math.min(1, 2200 / long);
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  const base = await sharp(photo, INPUT).rotate().flatten({ background: "#fff" }).resize(Math.round(w * scale), Math.round(h * scale)).greyscale().normalise().png().toBuffer();
  const skew = await estimateSkew(base);
  return skew ? sharp(base).rotate(-skew, { background: "#fff" }).png().toBuffer() : base;
}

export function turned(image: Buffer, degrees: 90 | 180 | 270): Promise<Buffer> {
  return sharp(image).rotate(degrees).png().toBuffer();
}
