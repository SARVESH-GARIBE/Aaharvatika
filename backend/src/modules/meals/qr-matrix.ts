import QRCode from "qrcode";

/** The QR code of a token as rows of "0"/"1" (the browser draws it; no image or HTML is produced here). */
export function qrMatrix(token: string): { size: number; rows: string[] } {
  const { modules } = QRCode.create(token, { errorCorrectionLevel: "M" });
  const rows: string[] = [];
  for (let r = 0; r < modules.size; r += 1) {
    let row = "";
    for (let c = 0; c < modules.size; c += 1) row += modules.get(r, c) ? "1" : "0";
    rows.push(row);
  }
  return { size: modules.size, rows };
}
