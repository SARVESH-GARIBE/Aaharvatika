import type { DelayView, PartnerStopView, PartnerTripView, ReportDelayRequest, UploadLocationsRequest, UploadLocationsResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** The delivery partner's own trips. Every call is scoped by the server to the signed-in partner's membership. */
const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/delivery/my/trips`;

export const listMyTrips = (messId: string, signal?: AbortSignal) => api<{ items: PartnerTripView[] }>(base(messId), signal ? { signal } : {});
export const listMyTripHistory = (messId: string, signal?: AbortSignal) => api<{ items: PartnerTripView[] }>(base(messId), { query: { history: 1 }, ...(signal ? { signal } : {}) });
export const getMyTrip = (messId: string, tripId: string, signal?: AbortSignal) => api<PartnerTripView>(`${base(messId)}/${encodeURIComponent(tripId)}`, signal ? { signal } : {});
export const startTrip = (messId: string, tripId: string) => api<PartnerTripView>(`${base(messId)}/${encodeURIComponent(tripId)}/start`, { method: "POST" });
export const endTrip = (messId: string, tripId: string) => api<PartnerTripView>(`${base(messId)}/${encodeURIComponent(tripId)}/end`, { method: "POST" });
export const markDelivered = (messId: string, tripId: string, stopId: string) =>
  api<PartnerStopView>(`${base(messId)}/${encodeURIComponent(tripId)}/stops/${encodeURIComponent(stopId)}/delivered`, { method: "POST" });
export const reportDelay = (messId: string, tripId: string, body: ReportDelayRequest) =>
  api<DelayView>(`${base(messId)}/${encodeURIComponent(tripId)}/delays`, { method: "POST", body });
export const uploadLocations = (messId: string, tripId: string, body: UploadLocationsRequest) =>
  api<UploadLocationsResponse>(`${base(messId)}/${encodeURIComponent(tripId)}/locations`, { method: "POST", body });
