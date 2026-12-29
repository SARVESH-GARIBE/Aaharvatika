import type {
  StudentImportCheckResponse,
  StudentImportConfirmRequest,
  StudentImportConfirmResponse,
  StudentImportPreviewResponse,
  StudentImportRow,
  StudentImportRowInput,
} from "@aaharvatika/shared";
import { api, READ_PHOTO_TIMEOUT_MS } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/student-import`;

/** Reads a photo of a registration page into rows to check. Writes nothing. */
export const previewImport = (messId: string, body: { fileName: string; data: string }) => api<StudentImportPreviewResponse>(`${base(messId)}/preview`, { method: "POST", body, timeoutMs: READ_PHOTO_TIMEOUT_MS });
/** The same checks on rows the person has edited. Writes nothing. */
export const checkImport = (messId: string, body: StudentImportConfirmRequest) => api<StudentImportCheckResponse>(`${base(messId)}/check`, { method: "POST", body });
/** Checks the rows once more and enrols the ready ones. Only called after the person has confirmed. */
export const confirmImport = (messId: string, body: StudentImportConfirmRequest) => api<StudentImportConfirmResponse>(`${base(messId)}/confirm`, { method: "POST", body });

/** A row as the server wants it back: the editable fields, the OCR text unchanged, and whether the person has accepted it. */
export function toInput(row: StudentImportRow): StudentImportRowInput {
  const { status: _status, flags: _flags, matches: _matches, ...input } = row;
  return input;
}
