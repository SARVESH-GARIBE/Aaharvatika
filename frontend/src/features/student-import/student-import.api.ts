import type { StudentImportCheckResponse, StudentImportConfirmResponse, StudentImportPreviewResponse, StudentImportRowInput } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/student-import`;
export const previewStudentFile = async (messId: string, file: File, mapping?: Record<string, string>) =>
  api<StudentImportPreviewResponse>(`${base(messId)}/preview`, { method: "POST", body: { fileName: file.name, data: await fileToBase64(file), ...(mapping ? { mapping } : {}) } });
export const checkStudentRows = (messId: string, rows: StudentImportRowInput[]) => api<StudentImportCheckResponse>(`${base(messId)}/check`, { method: "POST", body: { rows } });
export const confirmStudentRows = (messId: string, rows: StudentImportRowInput[]) => api<StudentImportConfirmResponse>(`${base(messId)}/confirm`, { method: "POST", body: { rows } });
