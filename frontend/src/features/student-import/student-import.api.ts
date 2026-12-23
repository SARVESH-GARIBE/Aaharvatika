import type { StudentImportCheckResponse, StudentImportConfirmResponse, StudentImportPreviewResponse, StudentImportRowInput } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";
import { fileToBase64 } from "../demo-import/demo-import.api";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/student-import`;
export const previewStudentFile = async (messId: string, file: File) =>
  api<StudentImportPreviewResponse>(`${base(messId)}/preview`, { method: "POST", body: { fileName: file.name, data: await fileToBase64(file) } });
export const checkStudentRows = (messId: string, rows: StudentImportRowInput[]) => api<StudentImportCheckResponse>(`${base(messId)}/check`, { method: "POST", body: { rows } });
export const confirmStudentRows = (messId: string, rows: StudentImportRowInput[]) => api<StudentImportConfirmResponse>(`${base(messId)}/confirm`, { method: "POST", body: { rows } });
