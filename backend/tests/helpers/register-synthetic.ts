/**
 * SYNTHETIC labelled student registers, for measuring the OCR reader. Everything here is made up: the names and numbers
 * are fictional and format-valid. A synthetic register is typeset text on a clean grid, degraded in controlled ways, so
 * it measures how well the reader copes with rotation, blur, dim light and tight columns. It says NOTHING about real
 * handwriting, which is a different and much harder problem; see docs/student-import.md.
 */
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";

export interface TruthRow {
  roll: string;
  name: string;
  phone: string;
  joined: string;
  fee: string;
  room: string;
}
export const TRUTH: TruthRow[] = [
  { roll: "AV101", name: "Aarav Sharma", phone: "9876543210", joined: "01/06/2026", fee: "3500", room: "A-101" },
  { roll: "AV102", name: "Diya Patil", phone: "9123456780", joined: "15/06/2026", fee: "2400", room: "B-12" },
  { roll: "AV103", name: "Kabir Deshmukh", phone: "8123456789", joined: "03/07/2026", fee: "3000", room: "C-7" },
  { roll: "AV104", name: "Ananya Kulkarni", phone: "7012345678", joined: "20/07/2026", fee: "1800", room: "A-204" },
  { roll: "AV105", name: "Vihaan Joshi", phone: "9988776655", joined: "05/08/2026", fee: "3500", room: "B-31" },
  { roll: "AV106", name: "Isha Mehta", phone: "9090909091", joined: "12/08/2026", fee: "2400", room: "D-3" },
  { roll: "AV107", name: "Reyansh More", phone: "8899001122", joined: "01/09/2026", fee: "3000", room: "C-18" },
  { roll: "AV108", name: "Sara Khan", phone: "9345678120", joined: "09/09/2026", fee: "3500", room: "A-110" },
  { roll: "AV109", name: "Arjun Nair", phone: "6234567891", joined: "18/09/2026", fee: "1800", room: "B-9" },
  { roll: "AV110", name: "Myra Chavan", phone: "9812345670", joined: "25/09/2026", fee: "3000", room: "D-22" },
];

export interface RegisterLayout {
  /** Heading text per column, in order. */
  headers: string[];
  /** Pixel x of each column's left edge. */
  xs: number[];
  fontPx: number;
  rowPx: number;
  ruled: boolean;
}
export const WIDE: RegisterLayout = { headers: ["Roll No", "Student Name", "Mobile", "Joining Date", "Monthly Fee", "Room"], xs: [50, 200, 520, 780, 1070, 1330], fontPx: 36, rowPx: 62, ruled: true };
/** Columns printed close together: the gap between a name and the next number is little more than a word space. */
export const TIGHT: RegisterLayout = { headers: ["Roll No", "Student Name", "Mobile", "Joining Date", "Monthly Fee", "Room"], xs: [40, 170, 440, 640, 860, 1060], fontPx: 32, rowPx: 56, ruled: false };

const cellsOf = (t: TruthRow) => [t.roll, t.name, t.phone.replace(/(\d{5})(\d{5})/, "$1 $2"), t.joined, `Rs ${t.fee}`, t.room];

/** A clean typeset register as a PNG. */
export function renderRegister(layout: RegisterLayout = WIDE, rows: TruthRow[] = TRUTH, title = "Aaharvatika Mess - Student Register"): Buffer {
  const width = layout.xs[layout.xs.length - 1]! + 330;
  const height = 150 + (rows.length + 1) * layout.rowPx + 40;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  ctx.font = `bold ${layout.fontPx + 6}px sans-serif`;
  ctx.fillText(title, 50, 70);
  const top = 150;
  ctx.font = `bold ${layout.fontPx}px sans-serif`;
  layout.headers.forEach((h, i) => ctx.fillText(h, layout.xs[i]!, top));
  ctx.font = `${layout.fontPx}px sans-serif`;
  rows.forEach((r, ri) => cellsOf(r).forEach((c, ci) => ctx.fillText(c, layout.xs[ci]!, top + (ri + 1) * layout.rowPx)));
  if (layout.ruled) {
    ctx.strokeStyle = "#222";
    ctx.lineWidth = 2;
    for (let i = 0; i <= rows.length + 1; i += 1) {
      const y = top - layout.fontPx + 4 + i * layout.rowPx;
      ctx.beginPath();
      ctx.moveTo(30, y);
      ctx.lineTo(width - 30, y);
      ctx.stroke();
    }
  }
  return canvas.toBuffer("image/png");
}

/** A tiny seeded generator, so a degraded image is the same every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());

async function raw(image: Buffer) {
  const { data, info } = await sharp(image).flatten({ background: "#fff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
const fromRaw = (data: Uint8Array | Buffer, width: number, height: number) => sharp(data, { raw: { width, height, channels: 1 } });

export const Degrade = {
  /** Leaning text, as a page held a few degrees off. */
  async rotate(image: Buffer, degrees: number): Promise<Buffer> {
    return sharp(image).rotate(degrees, { background: "#fff" }).png().toBuffer();
  },
  /** A page photographed sideways or upside down. */
  quarter(image: Buffer, degrees: 90 | 180 | 270): Promise<Buffer> {
    return sharp(image).rotate(degrees).png().toBuffer();
  },
  /** Out of focus or camera shake. */
  blur(image: Buffer, sigma: number): Promise<Buffer> {
    return sharp(image).blur(sigma).png().toBuffer();
  },
  /** Dim light: dark overall, a shadow across one side, grain, and a flat low contrast. */
  async lowLight(image: Buffer, seed = 7): Promise<Buffer> {
    const { data, width, height } = await raw(image);
    const r = rng(seed);
    const out = Buffer.alloc(data.length);
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        const shade = 0.28 + 0.3 * (x / width) + 0.06 * (1 - y / height);
        const v = data[y * width + x]! * shade + 18 + gauss(r) * 7;
        out[y * width + x] = Math.max(0, Math.min(255, Math.round(v)));
      }
    return fromRaw(out, width, height).jpeg({ quality: 70 }).toBuffer();
  },
  /** A phone photo of a page on a darker desk: a few degrees of tilt, perspective, uneven light, grain and JPEG. */
  async phonePhoto(image: Buffer, seed = 11): Promise<Buffer> {
    const { data, width, height } = await raw(image);
    const r = rng(seed);
    const pad = Math.round(Math.max(width, height) * 0.12);
    const W = width + 2 * pad;
    const H = height + 2 * pad;
    // Where the page's corners land in the photo.
    const dst = [
      [pad + 0.03 * width, pad - 0.01 * height],
      [pad + width * 1.0, pad + 0.035 * height],
      [pad + width * 0.97, pad + height * 1.02],
      [pad - 0.012 * width, pad + height * 0.965],
    ] as const;
    const src = [[0, 0], [width, 0], [width, height], [0, height]] as const;
    const h = homography(dst as unknown as number[][], src as unknown as number[][]);
    const out = Buffer.alloc(W * H);
    for (let y = 0; y < H; y += 1)
      for (let x = 0; x < W; x += 1) {
        const d = h[6]! * x + h[7]! * y + h[8]!;
        const u = (h[0]! * x + h[1]! * y + h[2]!) / d;
        const v = (h[3]! * x + h[4]! * y + h[5]!) / d;
        let value: number;
        if (u >= 0 && v >= 0 && u < width - 1 && v < height - 1) {
          const [ux, vy] = [Math.floor(u), Math.floor(v)];
          const [fx, fy] = [u - ux, v - vy];
          const g = (xx: number, yy: number) => data[yy * width + xx]!;
          value = (g(ux, vy) * (1 - fx) + g(ux + 1, vy) * fx) * (1 - fy) + (g(ux, vy + 1) * (1 - fx) + g(ux + 1, vy + 1) * fx) * fy;
          value *= 0.62 + 0.3 * (x / W); // lighting falls off to one side
        } else value = 70 + 14 * (y / H); // the desk
        out[y * W + x] = Math.max(0, Math.min(255, Math.round(value + gauss(r) * 5)));
      }
    return fromRaw(out, W, H).blur(0.7).jpeg({ quality: 65 }).toBuffer();
  },
  /** A small image, as from a low-resolution camera or a screenshot. */
  async lowResolution(image: Buffer, widthPx = 900): Promise<Buffer> {
    return sharp(image).resize({ width: widthPx }).jpeg({ quality: 75 }).toBuffer();
  },
  /** Salt-and-pepper speckle, as from a photocopy. */
  async speckle(image: Buffer, seed = 3): Promise<Buffer> {
    const { data, width, height } = await raw(image);
    const r = rng(seed);
    const out = Buffer.from(data);
    for (let i = 0; i < out.length; i += 1) {
      const p = r();
      if (p < 0.012) out[i] = 0;
      else if (p > 0.992) out[i] = 255;
    }
    return fromRaw(out, width, height).png().toBuffer();
  },
};

/** The homography taking each `from` point to the matching `to` point. */
function homography(from: number[][], to: number[][]): number[] {
  const m: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = from[i]!;
    const [u, v] = to[i]!;
    m.push([x!, y!, 1, 0, 0, 0, -u! * x!, -u! * y!, u!], [0, 0, 0, x!, y!, 1, -v! * x!, -v! * y!, v!]);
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
  const hh = new Array<number>(9).fill(1);
  for (let i = 7; i >= 0; i -= 1) {
    let s = m[i]![8]!;
    for (let c = i + 1; c < 8; c += 1) s -= m[i]![c]! * hh[c]!;
    hh[i] = s / m[i]![i]!;
  }
  return hh;
}

export interface Condition {
  name: string;
  /** What kind of difficulty this is, for the report. */
  kind: "clean" | "geometry" | "quality" | "layout";
  make: () => Promise<Buffer>;
}

/** The test set. Every condition shows the same ten students. */
export function conditions(): Condition[] {
  const wide = () => renderRegister(WIDE);
  const tight = () => renderRegister(TIGHT);
  return [
    { name: "printed, clean", kind: "clean", make: async () => wide() },
    { name: "printed, tight columns", kind: "layout", make: async () => tight() },
    { name: "rotated 3 degrees", kind: "geometry", make: () => Degrade.rotate(wide(), 3) },
    { name: "rotated -6 degrees", kind: "geometry", make: () => Degrade.rotate(wide(), -6) },
    { name: "sideways (90 degrees)", kind: "geometry", make: () => Degrade.quarter(wide(), 90) },
    { name: "upside down", kind: "geometry", make: () => Degrade.quarter(wide(), 180) },
    { name: "blurry (sigma 2)", kind: "quality", make: () => Degrade.blur(wide(), 2) },
    { name: "low light with shadow and grain", kind: "quality", make: async () => Degrade.lowLight(wide()) },
    { name: "phone photo on a desk (perspective)", kind: "geometry", make: async () => Degrade.phonePhoto(wide()) },
    { name: "low resolution (900 px)", kind: "quality", make: () => Degrade.lowResolution(wide()) },
    { name: "photocopy speckle", kind: "quality", make: () => Degrade.speckle(wide()) },
    { name: "tight columns + low light", kind: "layout", make: async () => Degrade.lowLight(tight()) },
  ];
}
