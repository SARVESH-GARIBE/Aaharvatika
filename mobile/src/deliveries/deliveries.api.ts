import type { CreateStaffInvitationRequest, CreateStaffInvitationResponse, CreateTripRequest, DelayView, DeliveryAddressInput, DeliveryAddressResponse, DeliveryPartnerView, TripListResponse, TripView } from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const base = (messId: string) => `${mess(messId)}/delivery/trips`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const act = (messId: string, tripId: string, tail: string) => api<unknown>(`${base(messId)}/${encodeURIComponent(tripId)}/${tail}`, { method: "POST", body: {} });

export const listTrips = (messId: string, signal?: AbortSignal) => api<TripListResponse>(base(messId), { query: { limit: 50 }, ...sig(signal) });
export const getTrip = (messId: string, tripId: string, signal?: AbortSignal) => api<TripView>(`${base(messId)}/${encodeURIComponent(tripId)}`, sig(signal));
export const confirmStop = (messId: string, tripId: string, stopId: string) => act(messId, tripId, `stops/${encodeURIComponent(stopId)}/confirm`);
export const cancelTrip = (messId: string, tripId: string) => act(messId, tripId, "cancel");
export const completeTrip = (messId: string, tripId: string) => act(messId, tripId, "complete");
export const reopenTrip = (messId: string, tripId: string) => act(messId, tripId, "reopen");
export const listDelays = (messId: string, tripId: string, signal?: AbortSignal) => api<{ items: DelayView[] }>(`${base(messId)}/${encodeURIComponent(tripId)}/delays`, sig(signal));
export const listPartners = (messId: string, signal?: AbortSignal) => api<{ items: DeliveryPartnerView[] }>(`${mess(messId)}/delivery/partners`, sig(signal));
export const invitePartner = (messId: string, body: CreateStaffInvitationRequest) => api<CreateStaffInvitationResponse>(`${mess(messId)}/staff-invitations`, { method: "POST", body });
export const createTrip = (messId: string, body: CreateTripRequest) => api<TripView>(base(messId), { method: "POST", body });
export const getAddress = (messId: string, studentId: string, signal?: AbortSignal) => api<DeliveryAddressResponse>(`${mess(messId)}/students/${encodeURIComponent(studentId)}/delivery-address`, sig(signal));
export const setAddress = (messId: string, studentId: string, body: DeliveryAddressInput) => api<DeliveryAddressResponse>(`${mess(messId)}/students/${encodeURIComponent(studentId)}/delivery-address`, { method: "PUT", body });
