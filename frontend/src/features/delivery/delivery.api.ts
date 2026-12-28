import type {
  ConfirmReceiptResponse,
  CreateTripRequest,
  DelayView,
  DeliveryAddressInput,
  TripRouteView,
  DeliveryAddressResponse,
  DeliveryPartnerView,
  IssuedLinkResponse,
  PublicAddressView,
  PublicTrackingView,
  StudentDeliveryResponse,
  TripListResponse,
  TripView,
} from "@aaharvatika/shared";
import { api, buildUrl } from "../../lib/api-client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const trip = (messId: string, tripId: string) => `${mess(messId)}/delivery/trips/${encodeURIComponent(tripId)}`;
const stop = (messId: string, tripId: string, stopId: string) => `${trip(messId, tripId)}/stops/${encodeURIComponent(stopId)}`;
const student = (messId: string, studentId: string) => `${mess(messId)}/students/${encodeURIComponent(studentId)}`;
const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

// ── Messwala ──────────────────────────────────────────────────────────────────────────────────────────────────
export const listTrips = (messId: string, query: { status?: string; date?: string }, signal?: AbortSignal) => api<TripListResponse>(`${mess(messId)}/delivery/trips`, { query, ...withSignal(signal) });
export const getTrip = (messId: string, tripId: string, signal?: AbortSignal) => api<TripView>(trip(messId, tripId), withSignal(signal));
export const createTrip = (messId: string, body: CreateTripRequest) => api<TripView>(`${mess(messId)}/delivery/trips`, { method: "POST", body });
export const tripAction = (messId: string, tripId: string, action: "cancel" | "complete" | "reopen") => api<TripView>(`${trip(messId, tripId)}/${action}`, { method: "POST", body: {} });
export const confirmStop = (messId: string, tripId: string, stopId: string) => api<TripView>(`${stop(messId, tripId, stopId)}/confirm`, { method: "POST", body: {} });
export const listPartners = (messId: string, signal?: AbortSignal) => api<{ items: DeliveryPartnerView[] }>(`${mess(messId)}/delivery/partners`, withSignal(signal));
export const listDelays = (messId: string, tripId: string, signal?: AbortSignal) => api<{ items: DelayView[] }>(`${trip(messId, tripId)}/delays`, withSignal(signal));

export const issueTrackingLink = (messId: string, tripId: string, stopId: string) => api<IssuedLinkResponse>(`${stop(messId, tripId, stopId)}/tracking-link`, { method: "POST", body: {} });
export const revokeTrackingLink = (messId: string, tripId: string, stopId: string) => api<void>(`${stop(messId, tripId, stopId)}/tracking-link/revoke`, { method: "POST", body: {} });
export const getStudentAddress = (messId: string, studentId: string, signal?: AbortSignal) => api<DeliveryAddressResponse>(`${student(messId, studentId)}/delivery-address`, withSignal(signal));
export const saveStudentAddress = (messId: string, studentId: string, body: DeliveryAddressInput) => api<DeliveryAddressResponse>(`${student(messId, studentId)}/delivery-address`, { method: "PUT", body });
export const issueAddressLink = (messId: string, studentId: string) => api<IssuedLinkResponse>(`${student(messId, studentId)}/delivery-address-link`, { method: "POST", body: {} });
export const revokeAddressLink = (messId: string, studentId: string) => api<void>(`${student(messId, studentId)}/delivery-address-link/revoke`, { method: "POST", body: {} });

/** Server-Sent Events: the notifications stream also carries `delivery` events ({ tripId }), for the messwala only. */
export const deliveryStreamUrl = (messId: string) => buildUrl(`${mess(messId)}/notifications/stream`, undefined);

// ── Student (public: the token in the path is the only credential) ──────────────────────────────────────────────
const publicBase = "/public/delivery";
export const getPublicTracking = (token: string, signal?: AbortSignal) => api<PublicTrackingView>(`${publicBase}/track/${encodeURIComponent(token)}`, withSignal(signal));
export const confirmReceipt = (token: string) => api<ConfirmReceiptResponse>(`${publicBase}/track/${encodeURIComponent(token)}/confirm`, { method: "POST", body: {} });
export const getPublicAddress = (token: string, signal?: AbortSignal) => api<PublicAddressView>(`${publicBase}/address/${encodeURIComponent(token)}`, withSignal(signal));
export const savePublicAddress = (token: string, body: DeliveryAddressInput) => api<PublicAddressView>(`${publicBase}/address/${encodeURIComponent(token)}`, { method: "PUT", body });

// ── Student (signed in: the session says who they are; the server only ever answers about THEIR own delivery) ──
const own = (messId: string) => `/student/messes/${encodeURIComponent(messId)}/delivery`;
export const getOwnDelivery = (messId: string, signal?: AbortSignal) => api<StudentDeliveryResponse>(own(messId), withSignal(signal));
export const confirmOwnReceipt = (messId: string, stopId: string) => api<ConfirmReceiptResponse>(`${own(messId)}/${encodeURIComponent(stopId)}/received`, { method: "POST", body: {} });

/** The addresses the messwala shares: this site's own origin, so they work on any deployment. */
export const absoluteUrl = (path: string) => `${window.location.origin}${path}`;

// ── Road route (computed by the backend, which runs the routing server; the type is a shared contract) ──────────────
export const getTripRoute = (messId: string, tripId: string, signal?: AbortSignal) => api<TripRouteView>(`${trip(messId, tripId)}/route`, withSignal(signal));
