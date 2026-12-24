import type { DemoImportCategory, DemoImportPreview, DemoImportResult, DemoImportStatus } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/demo-import`;
/** What is sent to preview and confirm: the files, and the person's corrections to what was detected in them. */
export interface ImportBatch {
  files: { name: string; data: string }[];
  mapping: Record<string, { category?: DemoImportCategory | null; columns?: Record<string, string | null> }>;
  skipInvalid: boolean;
  includeFutureAttendance: boolean;
}
export const previewDemoImport = (messId: string, body: ImportBatch) => api<DemoImportPreview>(`${base(messId)}/preview`, { method: "POST", body });
export const confirmDemoImport = (messId: string, body: ImportBatch) => api<DemoImportResult>(`${base(messId)}/confirm`, { method: "POST", body });

/** Whether this mess may import demo data. The Demo data entry is shown only when it is true. */
export function useDemoImportStatus(messId: string, enabled = true) {
  return useQuery({ queryKey: ["mess", messId, "demo-import", "status"], queryFn: ({ signal }) => api<DemoImportStatus>(`${base(messId)}/status`, { signal }), staleTime: 60_000, retry: false, enabled });
}

/** The chosen file as base64, without the "data:…;base64," prefix. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}
