import type { TripRouteView } from "@aaharvatika/shared";
import { api } from "../api/client";

/**
 * Road routes come from OUR backend (which runs the routing server), so the phone never needs to know where that server
 * is, and the partner, the owner and the student all see the same line and the same times. The shapes are shared contracts.
 */
export type { StudentRoute, TripRouteStop, TripRouteView } from "@aaharvatika/shared";
export type LngLatTuple = [number, number];

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}/delivery`;

/** The delivery partner's own trip. `phone` is where this phone says it is right now (used for this answer only). */
export const getMyTripRoute = (messId: string, tripId: string, phone: { latitude: number; longitude: number } | null, signal?: AbortSignal) =>
  api<TripRouteView>(`${mess(messId)}/my/trips/${encodeURIComponent(tripId)}/route`, { ...(phone ? { query: { lat: phone.latitude, lng: phone.longitude } } : {}), ...(signal ? { signal } : {}) });
/** Any trip of the mess (the owner's view). */
export const getTripRoute = (messId: string, tripId: string, signal?: AbortSignal) => api<TripRouteView>(`${mess(messId)}/trips/${encodeURIComponent(tripId)}/route`, signal ? { signal } : {});
