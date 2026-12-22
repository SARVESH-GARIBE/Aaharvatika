/**
 * Prepares a photo for upload: a large phone photo is shrunk to 2000 px so it sends quickly. Enlarging, straightening
 * and reading happen on the server. A format this browser cannot open (often HEIC) is sent as it is.
 */
export function receiptScale(width: number, height: number): number {
  return Math.min(1, 2000 / Math.max(width, height));
}

const SENT_AS_IS = ["image/png", "image/webp", "image/heic", "image/heif"];
function mimeTypeOf(blob: Blob, name: string): string {
  if (SENT_AS_IS.includes(blob.type)) return blob.type;
  return !blob.type && /\.hei[cf]$/i.test(name) ? "image/heic" : "image/jpeg";
}

export async function prepareReceipt(file: File): Promise<{ mimeType: string; data: string }> {
  let blob: Blob = file;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = receiptScale(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const context = canvas.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      // A transparent PNG would otherwise turn black as a JPEG.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/jpeg", 0.9));
    } catch {
      blob = file; // the server checks it, and says so if it cannot be read
    }
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(blob);
  });
  return { mimeType: mimeTypeOf(blob, file.name), data };
}
