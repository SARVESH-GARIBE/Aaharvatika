import sharp from "sharp";

/** Synthetic UPI payment screens (no real people, numbers or accounts), drawn as SVG and rendered to PNG. */
export interface Screen {
  name: string;
  width: number;
  height: number;
  dark: boolean;
  lines: { text: string; size: number; weight?: "bold" | "normal"; color?: string; y?: number }[];
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export async function render(screen: Screen, opts: { rotate?: 90 | 180 | 270; blur?: number; jpeg?: boolean; scale?: number } = {}): Promise<Buffer> {
  const bg = screen.dark ? "#121212" : "#ffffff";
  const fg = screen.dark ? "#f2f2f2" : "#202124";
  let y = Math.round(screen.height * 0.12);
  const body = screen.lines
    .map((l) => {
      y += l.y ?? Math.round(l.size * 1.9);
      return `<text x="${screen.width / 2}" y="${y}" font-family="Liberation Sans, Arial, sans-serif" font-size="${l.size}" font-weight="${l.weight ?? "normal"}" fill="${l.color ?? fg}" text-anchor="middle">${esc(l.text)}</text>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${screen.width}" height="${screen.height}"><rect width="100%" height="100%" fill="${bg}"/>${body}</svg>`;
  let img = sharp(Buffer.from(svg), { density: 72 });
  if (opts.scale && opts.scale !== 1) img = sharp(await img.png().toBuffer()).resize(Math.round(screen.width * opts.scale));
  if (opts.rotate) img = sharp(await img.png().toBuffer()).rotate(opts.rotate);
  if (opts.blur) img = sharp(await img.png().toBuffer()).blur(opts.blur);
  return opts.jpeg ? img.jpeg({ quality: 70 }).toBuffer() : img.png().toBuffer();
}

const phone = { width: 1080, height: 1920 };
export const SCREENS: Record<string, Screen> = {
  gpayLight: { name: "Google Pay", ...phone, dark: false, lines: [
    { text: "Payment successful", size: 56, weight: "bold" },
    { text: "₹4,500", size: 120, weight: "bold" },
    { text: "Paid to MESS OWNER", size: 44 },
    { text: "12 Dec 2026, 6:42 pm", size: 40 },
    { text: "UPI transaction ID", size: 36 },
    { text: "412345678901", size: 44 },
    { text: "Google Pay", size: 36 },
  ] },
  phonepeDark: { name: "PhonePe dark", ...phone, dark: true, lines: [
    { text: "Transaction Successful", size: 56, weight: "bold" },
    { text: "₹ 12,500.00", size: 110, weight: "bold" },
    { text: "Paid to Ravi Catering", size: 44 },
    { text: "Dec 12, 2026 at 06:42 PM", size: 40 },
    { text: "Transaction ID", size: 36 },
    { text: "T2612121842123456789012", size: 40 },
    { text: "UTR: 612345678901", size: 40 },
    { text: "PhonePe", size: 36 },
  ] },
  paytm: { name: "Paytm", ...phone, dark: false, lines: [
    { text: "Money Sent Successfully", size: 52, weight: "bold" },
    { text: "Rs. 1,25,000", size: 100, weight: "bold" },
    { text: "To: Aaharvatika Mess", size: 44 },
    { text: "12/12/2026 06:42 PM", size: 40 },
    { text: "UPI Ref No: 612345678902", size: 42 },
    { text: "Paytm", size: 36 },
  ] },
  bank: { name: "Bank receipt", width: 800, height: 1100, dark: false, lines: [
    { text: "UPI Payment Receipt", size: 40, weight: "bold" },
    { text: "Amount: INR 950.50", size: 36 },
    { text: "Date: 2026-12-10", size: 32 },
    { text: "Ref No: 534512345678", size: 32 },
    { text: "Mode: IMPS", size: 32 },
  ] },
  noRef: { name: "No reference", ...phone, dark: false, lines: [
    { text: "Payment successful", size: 56, weight: "bold" },
    { text: "₹ 3,200", size: 120, weight: "bold" },
    { text: "11 Dec 2026", size: 44 },
    { text: "PhonePe", size: 40 },
  ] },
};
