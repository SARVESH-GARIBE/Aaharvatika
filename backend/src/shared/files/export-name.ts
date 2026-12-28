/** File names for exports: ASCII only (they travel in a header), the period or the day in the name, and the right extension. */
export const EXPORT_TYPES = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
} as const;
export type ExportFormat = keyof typeof EXPORT_TYPES;

/** An unknown or missing format is CSV, as the expense export always was. */
export const exportFormat = (value: unknown): ExportFormat => (value === "xlsx" || value === "pdf" ? value : "csv");

/** For example "expenses_2026-12-01_to_2026-12-28.pdf", "expenses_from_2026-12-01.csv" or "students_2026-12-28.xlsx". */
export function exportFileName(base: string, format: ExportFormat, range: { from?: string | undefined; to?: string | undefined } = {}, today = new Date().toISOString().slice(0, 10)): string {
  const part = range.from && range.to ? `${range.from}_to_${range.to}` : range.from ? `from_${range.from}` : range.to ? `until_${range.to}` : today;
  return `${base}_${part}.${format}`;
}

/** The headers of a downloaded file: never cached or sniffed, and named. */
export const exportHeaders = (name: string, format: ExportFormat) => ({
  "Cache-Control": "private, no-store",
  "Content-Disposition": `attachment; filename="${name}"`,
  "Content-Type": EXPORT_TYPES[format],
  "X-Content-Type-Options": "nosniff",
});
