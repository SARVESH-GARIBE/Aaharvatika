export interface PickedFile {
  name: string;
  size: number;
  /** The file, base64 encoded. */
  data: string;
}

const TYPES = ["application/pdf", "text/csv", "text/comma-separated-values", "image/jpeg", "image/png", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"];

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(blob);
  });

/**
 * Lets the owner choose a file. Null when they cancel. The picker is loaded only here, so an installed app built
 * before it was added still starts; it just cannot import until it is rebuilt.
 */
export async function pickStudentFile(maxBytes: number): Promise<PickedFile | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const picker = require("expo-document-picker") as typeof import("expo-document-picker");
  const result = await picker.getDocumentAsync({ type: TYPES, copyToCacheDirectory: true });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  if ((asset.size ?? 0) > maxBytes) return { name: asset.name, size: asset.size ?? 0, data: "" };
  const blob = await (await fetch(asset.uri)).blob();
  return { name: asset.name, size: blob.size, data: await base64(blob) };
}
