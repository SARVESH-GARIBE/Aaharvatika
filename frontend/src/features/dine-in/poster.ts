import QRCode from "qrcode";

const W = 1240;
const H = 1754; // A4 at 150 dpi
const TERRACOTTA = "#C74732";
const IVORY = "#FAF4E6";
const CHARCOAL = "#2b2623";

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

/** The printable poster: the mess's name, the QR and three steps. Returns a PNG data URL, or null where canvas is unavailable. */
export async function drawPoster({ messName, url }: { messName: string; url: string }): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = IVORY;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = TERRACOTTA;
  ctx.fillRect(0, 0, W, 36);
  ctx.fillRect(0, H - 36, W, 36);

  ctx.textAlign = "center";
  ctx.fillStyle = TERRACOTTA;
  ctx.font = "600 44px Georgia, serif";
  ctx.fillText("Aaharvatika", W / 2, 150);
  ctx.fillStyle = CHARCOAL;
  ctx.font = "700 84px system-ui, sans-serif";
  let y = 290;
  for (const line of wrap(ctx, messName, W - 200).slice(0, 2)) {
    ctx.fillText(line, W / 2, y);
    y += 100;
  }
  ctx.font = "400 46px system-ui, sans-serif";
  ctx.fillText("Scan to see your meals for today", W / 2, y + 20);

  const qr = new Image();
  const dataUrl = await QRCode.toDataURL(url, { width: 760, margin: 1, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#FFFFFF" } });
  await new Promise<void>((resolve, reject) => {
    qr.onload = () => resolve();
    qr.onerror = () => reject(new Error("QR image failed"));
    qr.src = dataUrl;
  });
  const size = 760;
  const top = y + 80;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect((W - size) / 2 - 36, top - 36, size + 72, size + 72);
  ctx.drawImage(qr, (W - size) / 2, top, size, size);

  ctx.fillStyle = CHARCOAL;
  ctx.textAlign = "left";
  const steps = ["Scan this code with your phone camera.", "Enter your registered mobile number.", "Enter the 6-digit code from WhatsApp."];
  let sy = top + size + 140;
  steps.forEach((s, i) => {
    ctx.fillStyle = TERRACOTTA;
    ctx.beginPath();
    ctx.arc(250, sy - 14, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 36px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(i + 1), 250, sy - 2);
    ctx.fillStyle = CHARCOAL;
    ctx.textAlign = "left";
    ctx.font = "400 42px system-ui, sans-serif";
    ctx.fillText(s, 310, sy);
    sy += 96;
  });
  return canvas.toDataURL("image/png");
}
