import {
  IDEMPOTENCY_KEY_HEADER,
  type CancelGuestMealRequest,
  type CreateGuestMealRequest,
  type GuestMealDetail,
  type GuestMealListResponse,
  type GuestMealView,
  type GuestPricesResponse,
  type GuestRevenueResponse,
  type KitchenGuestsResponse,
  type RecordGuestPaymentRequest,
} from "@aaharvatika/shared";
import { api } from "../api/client";

const e = encodeURIComponent;
const base = (messId: string) => `/messes/${e(messId)}/guest-meals`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const keyed = (key: string) => ({ headers: { [IDEMPOTENCY_KEY_HEADER]: key } });

export const listGuests = (messId: string, from: string, to: string, signal?: AbortSignal) => api<GuestMealListResponse>(base(messId), { query: { from, to, limit: 200 }, ...sig(signal) });
export const getGuest = (messId: string, id: string, signal?: AbortSignal) => api<GuestMealDetail>(`${base(messId)}/${e(id)}`, sig(signal));
export const getGuestPrices = (messId: string, signal?: AbortSignal) => api<GuestPricesResponse>(`${base(messId)}/prices`, sig(signal));
export const setGuestPrice = (messId: string, mealTypeId: string, pricePaise: number) => api<GuestPricesResponse>(`${base(messId)}/prices/${e(mealTypeId)}`, { method: "PUT", body: { pricePaise } });
export const getGuestReport = (messId: string, from: string, to: string, signal?: AbortSignal) => api<GuestRevenueResponse>(`${base(messId)}/report`, { query: { from, to }, ...sig(signal) });

// Writes. Registering and paying carry an Idempotency-Key: a retry after a timeout never records the same thing twice.
export const createGuest = (messId: string, body: CreateGuestMealRequest, key: string) => api<GuestMealDetail>(base(messId), { method: "POST", body, ...keyed(key) });
export const collectGuest = (messId: string, id: string) => api<GuestMealView>(`${base(messId)}/${e(id)}/collect`, { method: "POST", body: {} });
export const cancelGuest = (messId: string, id: string, body: CancelGuestMealRequest) => api<GuestMealDetail>(`${base(messId)}/${e(id)}/cancel`, { method: "POST", body });
export const recordGuestPayment = (messId: string, id: string, body: RecordGuestPaymentRequest, key: string) => api<GuestMealDetail>(`${base(messId)}/${e(id)}/payments`, { method: "POST", body, ...keyed(key) });
export const cancelGuestPayment = (messId: string, id: string, paymentId: string, body: CancelGuestMealRequest) => api<GuestMealDetail>(`${base(messId)}/${e(id)}/payments/${e(paymentId)}/cancel`, { method: "POST", body });

// The kitchen: who and how many, never a price. The mess comes from the caller's own kitchen membership.
export const getKitchenGuests = (signal?: AbortSignal) => api<KitchenGuestsResponse>("/kitchen/guest-meals", sig(signal));
export const collectKitchenGuest = (id: string) => api<{ id: string; guestName: string; mealName: string; quantity: number; status: string; collectedAt: string | null }>(`/kitchen/guest-meals/${e(id)}/collect`, { method: "POST", body: {} });
