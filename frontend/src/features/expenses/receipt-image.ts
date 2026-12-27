import { EXPENSE_LIMITS } from "@aaharvatika/shared";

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

/** The server refuses a larger picture than this once base64-encoded (4 MiB of image). */
export const MAX_SEND_CHARS = Math.ceil(EXPENSE_LIMITS.maxImageBytes / 3) * 4;
const LARGEST_PICK = 40 * 1024 * 1024;

/** Why a chosen file cannot be used, in words for the person; null when it can be tried. Checked before anything is sent. */
export function photoProblem(file: { name: string; type: string; size: number }): string | null {
  if (file.size === 0) return "That file is empty. Take the photo again or choose another one.";
  const isImage = file.type.startsWith("image/") || /\.(jpe?g|png|webp|hei[cf])$/i.test(file.name);
  if (!isImage) return "That file is not a photo. Choose a JPEG, PNG, WebP or HEIC picture.";
  if (file.size > LARGEST_PICK) return "That photo is too large (over 40 MB). Choose a smaller one or lower the camera quality.";
  return null;
}

/** Draws the picture upright on white at `longSide` px and encodes it; null when this browser cannot open the format. */
async function reencode(file: File, longSide: number, quality: number): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height));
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
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/jpeg", quality));
  } catch {
    return null; // the server checks it, and says so if it cannot be read
  }
}

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file. Choose it again."));
    reader.readAsDataURL(blob);
  });

export async function prepareReceipt(file: File): Promise<{ mimeType: string; data: string }> {
  const problem = photoProblem(file);
  if (problem) throw new Error(problem);
  // Shrink to 2000 px; if that is still too big to send, try smaller until it fits.
  for (const [longSide, quality] of [[2000, 0.9], [1600, 0.82], [1200, 0.75]] as const) {
    const blob = await reencode(file, longSide, quality);
    if (!blob) break;
    const data = await toBase64(blob);
    if (data.length <= MAX_SEND_CHARS) return { mimeType: "image/jpeg", data };
  }
  // This browser could not open the picture (often HEIC): it goes as it is, if it is small enough for the server.
  const data = await toBase64(file);
  if (data.length > MAX_SEND_CHARS) throw new Error("This photo is too large to send and this browser cannot shrink it. Take it as a JPEG, or choose a smaller picture.");
  return { mimeType: mimeTypeOf(file, file.name), data };
}
