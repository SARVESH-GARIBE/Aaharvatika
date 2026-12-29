import type { KitchenQrKitchenView } from "@aaharvatika/shared";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { api } from "../api/client";

export const getKitchenQr = (signal?: AbortSignal) => api<KitchenQrKitchenView>("/kitchen/kitchen-qr", signal ? { signal } : {});

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** The QR as an SVG string drawn from the server's module matrix (rows of "0"/"1"), with a white quiet zone of 4 modules. */
export function qrSvg(rows: string[]): string {
  const quiet = 4;
  const n = rows.length + quiet * 2;
  const rects = rows.flatMap((row, y) => {
    const out: string[] = [];
    let start = -1;
    for (let x = 0; x <= row.length; x++) {
      const dark = x < row.length && row[x] === "1";
      if (dark && start < 0) start = x;
      if (!dark && start >= 0) {
        out.push(`<rect x="${start + quiet}" y="${y + quiet}" width="${x - start}" height="1"/>`);
        start = -1;
      }
    }
    return out;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><g fill="#000">${rects.join("")}</g></svg>`;
}

/** The printable poster: the mess's name, the QR and three steps, in the app's terracotta and ivory. */
export function posterHtml(messName: string, rows: string[]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:A4;margin:0}body{margin:0;background:#FAF4E6;font-family:sans-serif;color:#2b2623;text-align:center}
.bar{height:18px;background:#C74732}h1{margin:28px 24px 4px;font-size:34px}.brand{margin-top:34px;color:#C74732;font:600 22px serif}
.qr{width:62%;margin:24px auto;background:#fff;padding:14px}ol{display:inline-block;text-align:left;font-size:20px;line-height:1.7}
</style></head><body><div class="bar"></div><div class="brand">Aaharvatika</div><h1>${esc(messName)}</h1><p style="font-size:20px">Scan to see your meals for today</p>
<div class="qr">${qrSvg(rows)}</div><ol><li>Scan this code with your phone camera.</li><li>Enter your registered mobile number.</li><li>Enter the 6-digit code from WhatsApp.</li></ol></body></html>`;
}

/** Opens the Android print dialog (which can also save a PDF). */
export const printPoster = (messName: string, rows: string[]) => Print.printAsync({ html: posterHtml(messName, rows) });

/** Makes a PDF and opens the share sheet so it can be saved, sent or opened elsewhere. Returns false where sharing is unavailable. */
export async function sharePosterPdf(messName: string, rows: string[]): Promise<boolean> {
  const { uri } = await Print.printToFileAsync({ html: posterHtml(messName, rows) });
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(uri, { mimeType: "application/pdf", dialogTitle: "Kitchen QR", UTI: "com.adobe.pdf" });
  return true;
}
