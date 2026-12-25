/**
 * A student's permanent QR code (docs/features/04-qr-meal-attendance.md). One live code per student per mess.
 * The QR carries ONLY an opaque random token (`AVS1.` + 22 base64url characters = 128 random bits): no name,
 * phone, mess or plan in it. The prefix differs from a meal pass (`AHV1.`), so the two cannot be confused.
 */
export const STUDENT_QR_TOKEN_PREFIX = "AVS1.";
/** Exact token shape; anything else is "invalid" without a database lookup. */
export const STUDENT_QR_TOKEN_PATTERN = /^AVS1\.[A-Za-z0-9_-]{22}$/;

/** GET / reissue answer, messwala only (students:manage), never cached. */
export interface StudentQrResponse {
  studentName: string;
  token: string;
  /** The QR modules as rows of "0"/"1"; the browser draws them. */
  qr: { size: number; rows: string[] };
  /** When THIS code was created (a reissue creates a new one). */
  createdAt: string;
}
