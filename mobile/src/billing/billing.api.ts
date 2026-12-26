import { IDEMPOTENCY_KEY_HEADER } from "@aaharvatika/shared";
import type {
  PaymentScanResponse,
  AccountDetailResponse,
  AccountListResponse,
  CycleListResponse,
  CycleSummaryResponse,
  LedgerEntryResponse,
  PaymentCheckRequest,
  PaymentCheckResponse,
  RecordPaymentRequest,
  RecordPaymentResponse,
  ReverseEntryRequest,
  StatementView,
  StudentBillResponse,
  TodayPaymentsResponse,
} from "@aaharvatika/shared";
import { api } from "../api/client";

export type AccountFilter = "all" | "due" | "credit" | "settled";

const b = (messId: string) => `/messes/${encodeURIComponent(messId)}/billing`;
const e = encodeURIComponent;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const keyed = (key: string) => ({ headers: { [IDEMPOTENCY_KEY_HEADER]: key } });

export const listAccounts = (messId: string, status: AccountFilter, signal?: AbortSignal) => api<AccountListResponse>(`${b(messId)}/accounts`, { query: { status }, ...sig(signal) });
export const getAccount = (messId: string, memberId: string, signal?: AbortSignal) => api<AccountDetailResponse>(`${b(messId)}/accounts/${e(memberId)}`, sig(signal));
export const getTodayPayments = (messId: string, signal?: AbortSignal) => api<TodayPaymentsResponse>(`${b(messId)}/payments/today`, sig(signal));
export const listCycles = (messId: string, signal?: AbortSignal) => api<CycleListResponse>(`${b(messId)}/cycles`, sig(signal));
export const getCycleSummary = (messId: string, cycleId: string, signal?: AbortSignal) => api<CycleSummaryResponse>(`${b(messId)}/summary`, { query: { cycle: cycleId }, ...sig(signal) });
export const getStatement = (messId: string, statementId: string, signal?: AbortSignal) => api<StatementView>(`${b(messId)}/statements/${e(statementId)}`, sig(signal));

/** The student's bill as a UPI QR for the mess's PRIMARY UPI account. Showing it records nothing. */
export const getBillQr = (messId: string, memberId: string, signal?: AbortSignal) => api<StudentBillResponse>(`${b(messId)}/accounts/${e(memberId)}/upi`, sig(signal));

// ── Writes: payments:record. Every one carries an Idempotency-Key. ──
export const checkPayment = (messId: string, memberId: string, body: PaymentCheckRequest) => api<PaymentCheckResponse>(`${b(messId)}/accounts/${e(memberId)}/payments/check`, { method: "POST", body });
/** Reads a picture of a payment proof into SUGGESTED fields. Records nothing; the picture is not stored. */
export const scanPaymentProof = (messId: string, body: { mimeType: "image/jpeg"; data: string }) => api<PaymentScanResponse>(`${b(messId)}/payment-scan`, { method: "POST", body });
export const recordPayment = (messId: string, memberId: string, body: RecordPaymentRequest, key: string) => api<RecordPaymentResponse>(`${b(messId)}/accounts/${e(memberId)}/payments`, { method: "POST", body, ...keyed(key) });
export const reverseEntry = (messId: string, entryId: string, body: ReverseEntryRequest, key: string) => api<LedgerEntryResponse>(`${b(messId)}/ledger/${e(entryId)}/reverse`, { method: "POST", body, ...keyed(key) });
