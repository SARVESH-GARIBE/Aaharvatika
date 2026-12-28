/**
 * Downloading a file from the server (an export, a receipt photo) and handing it to the person. The server answers only
 * to the session cookie, so this uses the same cookie-carrying fetch as the rest of the app. A file is written to the
 * app's cache folder, which the system may clear, and is shared through Android's own share sheet (Drive, WhatsApp,
 * Files, email...), so Aaharvatika asks for no storage permission.
 */
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { ApiError } from "../api/client";
import { apiBase } from "../config";

export const DOWNLOAD_TIMEOUT_MS = 60_000;

export const EXPORT_FORMATS = [
  { format: "csv", label: "CSV", mimeType: "text/csv", hint: "Opens in any spreadsheet app" },
  { format: "xlsx", label: "Excel", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", hint: "An .xlsx workbook" },
  { format: "pdf", label: "PDF", mimeType: "application/pdf", hint: "To read or print" },
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number]["format"];

export interface Downloaded {
  bytes: Uint8Array;
  /** The file's name as the server gave it, made safe; null when the server gave none. */
  name: string | null;
  mimeType: string;
}

/** A name that is safe to write to the cache folder: letters, digits, dots, dashes and underscores only. */
export function safeFileName(name: string | null | undefined, fallback: string): string {
  const cleaned = (name ?? "").split(/[\\/]/).pop()?.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") ?? "";
  return cleaned.length > 0 && cleaned.length <= 120 ? cleaned : fallback;
}

/** The file name in a Content-Disposition header, if there is one. */
export function nameFromDisposition(header: string | null): string | null {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header ?? "");
  return m?.[1] ? safeFileName(decodeURIComponent(m[1]), "") || null : null;
}

export async function download(path: string, query: Record<string, string | undefined> = {}, signal?: AbortSignal): Promise<Downloaded> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") params.set(k, v);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DOWNLOAD_TIMEOUT_MS);
  const forward = () => controller.abort();
  signal?.addEventListener("abort", forward);
  let response: Response;
  try {
    const qs = params.toString();
    response = await fetch(`${apiBase()}${path}${qs ? `?${qs}` : ""}`, { credentials: "include", signal: controller.signal });
  } catch (cause) {
    if (timedOut) throw new ApiError(0, "TIMEOUT", "The server took too long to respond");
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK_ERROR", "Cannot reach the server");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: { code?: unknown; message?: unknown; requestId?: unknown } } | undefined;
    const e = body?.error;
    throw new ApiError(response.status, typeof e?.code === "string" ? e.code : "UNKNOWN_ERROR", typeof e?.message === "string" ? e.message : "Something went wrong", undefined, typeof e?.requestId === "string" ? e.requestId : undefined);
  }
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    name: nameFromDisposition(response.headers.get("Content-Disposition")),
    mimeType: response.headers.get("Content-Type")?.split(";")[0]?.trim() || "application/octet-stream",
  };
}

/** Writes the bytes to the cache folder and returns the file's address. An older file of the same name is replaced. */
export async function saveToCache(name: string, bytes: Uint8Array): Promise<string> {
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  await file.write(bytes);
  return file.uri;
}

export type ShareResult = "shared" | "unavailable";

/** Opens the share sheet for a saved file. "unavailable" when this phone cannot share files. */
export async function shareFile(uri: string, mimeType: string, title: string): Promise<ShareResult> {
  if (!(await Sharing.isAvailableAsync())) return "unavailable";
  await Sharing.shareAsync(uri, { mimeType, dialogTitle: title });
  return "shared";
}

/** Download, save, share: what the Export buttons do. */
export async function downloadAndShare(path: string, query: Record<string, string | undefined>, fallbackName: string, title: string): Promise<{ name: string; result: ShareResult }> {
  const file = await download(path, query);
  const name = safeFileName(file.name, fallbackName);
  const uri = await saveToCache(name, file.bytes);
  return { name, result: await shareFile(uri, file.mimeType, title) };
}

const CHUNK = 0x8000;
/** Base64 of the bytes (for showing a downloaded picture without writing it anywhere). */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}
