/** Saves the QR as a PNG with the student's name under it, so the messwala can send the right one. */
export function downloadQrImage(rows: string[], name: string): void {
  const cell = 12;
  const quiet = 4;
  const side = (rows.length + quiet * 2) * cell;
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side + 60;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) if (row[x] === "1") ctx.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
  });
  ctx.font = "bold 32px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(name, side / 2, side + 30, side - 20);
  const link = document.createElement("a");
  link.href = canvas.toDataURL("image/png");
  link.download = `qr-${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "student"}.png`;
  link.click();
}
