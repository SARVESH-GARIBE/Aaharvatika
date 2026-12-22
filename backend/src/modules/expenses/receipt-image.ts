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

type Point = [number, number];

/** The grey level that best separates two groups of pixels (a dark surface from pale paper). */
function otsu(grey: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of grey) hist[v]! += 1;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * hist[i]!;
  let below = 0;
  let sumBelow = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t += 1) {
    below += hist[t]!;
    if (!below) continue;
    const above = grey.length - below;
    if (!above) break;
    sumBelow += t * hist[t]!;
    const between = below * above * (sumBelow / below - (sum - sumBelow) / above) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/** The homography taking each `from` point to the matching `to` point (eight unknowns, Gaussian elimination). */
function homography(from: Point[], to: Point[]): number[] {
  const m: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = from[i]!;
    const [u, v] = to[i]!;
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let i = 0; i < 8; i += 1) {
    let pivot = i;
    for (let r = i + 1; r < 8; r += 1) if (Math.abs(m[r]![i]!) > Math.abs(m[pivot]![i]!)) pivot = r;
    [m[i], m[pivot]] = [m[pivot]!, m[i]!];
    for (let r = i + 1; r < 8; r += 1) {
      const f = m[r]![i]! / m[i]![i]!;
      for (let c = i; c <= 8; c += 1) m[r]![c]! -= f * m[i]![c]!;
    }
  }
  const h = new Array<number>(9).fill(1);
  for (let i = 7; i >= 0; i -= 1) {
    let s = m[i]![8]!;
    for (let c = i + 1; c < 8; c += 1) s -= m[i]![c]! * h[c]!;
    h[i] = s / m[i]![i]!;
  }
  return h;
}

/**
 * The second attempt at a photo that did not read cleanly: find the receipt (the biggest pale area, as paper on a
 * darker surface), cut it out, and when it is tilted or seen at an angle stretch its four corners into a flat
 * rectangle. The usual straightening looks at where the text lies and is thrown off by whatever is around the paper.
 * Null when no receipt-sized pale area is found (a white receipt on a white desk, or a photo that is all paper).
 * Works on a grey copy of at most 2200 px, so memory stays small whatever the camera.
 */
export async function rectifyReceipt(photo: Buffer): Promise<Buffer | null> {
  try {
    const { data: grey, info } = await sharp(photo, INPUT).rotate().flatten({ background: "#fff" }).resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const { width: W, height: H } = info;
    const { data: small, info: smallInfo } = await sharp(grey, { raw: { width: W, height: H, channels: 1 } }).resize({ width: 400, height: 400, fit: "inside" }).blur(1.2).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    const [sw, sh] = [smallInfo.width, smallInfo.height];
    const t = otsu(small);
    const pale = new Uint8Array(sw * sh);
    for (let i = 0; i < pale.length; i += 1) pale[i] = small[i]! > t ? 1 : 0;

    // The biggest connected pale area.
    const label = new Int32Array(pale.length);
    const stack = new Int32Array(pale.length);
    let bestId = 0;
    let bestArea = 0;
    let id = 0;
    for (let start = 0; start < pale.length; start += 1) {
      if (!pale[start] || label[start]) continue;
      id += 1;
      let top = 0;
      let area = 0;
      stack[top++] = start;
      label[start] = id;
      while (top) {
        const p = stack[--top]!;
        area += 1;
        const x = p % sw;
        const y = (p - x) / sw;
        if (x > 0 && pale[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[top++] = p - 1; }
        if (x < sw - 1 && pale[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[top++] = p + 1; }
        if (y > 0 && pale[p - sw] && !label[p - sw]) { label[p - sw] = id; stack[top++] = p - sw; }
        if (y < sh - 1 && pale[p + sw] && !label[p + sw]) { label[p + sw] = id; stack[top++] = p + sw; }
      }
      if (area > bestArea) {
        bestArea = area;
        bestId = id;
      }
    }
    const share = bestArea / pale.length;
    // Too little is a patch of something else; nearly all is a photo with no surface around the paper to find.
    if (share < 0.12 || share > 0.9) return null;

    let tl: Point = [0, 0], tr: Point = [0, 0], br: Point = [0, 0], bl: Point = [0, 0];
    let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
    let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
    for (let i = 0; i < label.length; i += 1) {
      if (label[i] !== bestId) continue;
      const x = i % sw;
      const y = (i - x) / sw;
      if (x + y < minSum) { minSum = x + y; tl = [x, y]; }
      if (x + y > maxSum) { maxSum = x + y; br = [x, y]; }
      if (x - y > maxDiff) { maxDiff = x - y; tr = [x, y]; }
      if (x - y < minDiff) { minDiff = x - y; bl = [x, y]; }
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    const k = W / sw;
    const up = (p: Point): Point => [p[0] * k, p[1] * k];
    const corners = [up(tl), up(tr), up(br), up(bl)];
    const box = [x0 * k, y0 * k, x1 * k, y1 * k] as const;
    const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const outW = Math.round(Math.max(dist(corners[0]!, corners[1]!), dist(corners[3]!, corners[2]!)));
    const outH = Math.round(Math.max(dist(corners[0]!, corners[3]!), dist(corners[1]!, corners[2]!)));
    // How far the corners are from the corners of the bounding box: near zero means the paper is already upright.
    const boxCorners: Point[] = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    const off = Math.max(...corners.map((c) => Math.min(...boxCorners.map((b) => dist(c, b))))) / Math.max(outW, outH, 1);

    if (off >= 0.025 && outW >= 100 && outH >= 100) {
      const back = homography([[0, 0], [outW - 1, 0], [outW - 1, outH - 1], [0, outH - 1]], corners);
      const out = Buffer.alloc(outW * outH);
      const at = (x: number, y: number) => grey[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
      for (let y = 0; y < outH; y += 1)
        for (let x = 0; x < outW; x += 1) {
          const d = back[6]! * x + back[7]! * y + back[8]!;
          const u = (back[0]! * x + back[1]! * y + back[2]!) / d;
          const v = (back[3]! * x + back[4]! * y + back[5]!) / d;
          const [ux, vy] = [Math.floor(u), Math.floor(v)];
          const [fx, fy] = [u - ux, v - vy];
          out[y * outW + x] = (at(ux, vy) * (1 - fx) + at(ux + 1, vy) * fx) * (1 - fy) + (at(ux, vy + 1) * (1 - fx) + at(ux + 1, vy + 1) * fx) * fy;
        }
      return await sharp(out, { raw: { width: outW, height: outH, channels: 1 } }).png().toBuffer();
    }
    // Upright already: just the paper, with a small margin.
    const margin = Math.round(0.02 * Math.max(box[2] - box[0], box[3] - box[1]));
    const left = Math.max(0, Math.floor(box[0]) - margin);
    const topEdge = Math.max(0, Math.floor(box[1]) - margin);
    return await sharp(grey, { raw: { width: W, height: H, channels: 1 } })
      .extract({ left, top: topEdge, width: Math.min(W - left, Math.ceil(box[2] - box[0]) + 2 * margin), height: Math.min(H - topEdge, Math.ceil(box[3] - box[1]) + 2 * margin) })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}
