import type { DelayReason, DeliveryStopStatus, DeliveryTripStatus, PartnerStopView, PartnerTripView } from "@aaharvatika/shared";
import type { Tone } from "../today/view";

export const TRIP_STATUS: Record<DeliveryTripStatus, { text: string; tone: Tone }> = {
  PLANNED: { text: "Ready to start", tone: "info" },
  ACTIVE: { text: "On the way", tone: "success" },
  COMPLETED: { text: "Finished", tone: "neutral" },
  CANCELLED: { text: "Cancelled", tone: "danger" },
};

export const STOP_STATUS: Record<DeliveryStopStatus, { text: string; tone: Tone }> = {
  ASSIGNED: { text: "To deliver", tone: "warning" },
  DELIVERED: { text: "Delivered", tone: "info" },
  CONFIRMED: { text: "Received", tone: "success" },
  CANCELLED: { text: "Cancelled", tone: "danger" },
};

export const DELAY_LABEL: Record<DelayReason, string> = {
  TRAFFIC: "Traffic",
  VEHICLE_ISSUE: "Vehicle problem",
  WEATHER: "Weather",
  KITCHEN_DELAY: "Food not ready",
  CANNOT_FIND_ADDRESS: "Cannot find the address",
  STUDENT_UNREACHABLE: "Student not reachable",
  OTHER: "Other",
};

/** Stops in the order the messwala set. */
export const orderedStops = (trip: PartnerTripView): PartnerStopView[] => [...trip.stops].sort((a, b) => a.sequence - b.sequence);

/** Still to deliver: neither delivered, received nor cancelled. */
export const isPending = (s: PartnerStopView) => s.status === "ASSIGNED";

/** The stop to go to next: the first one still to deliver, in order. */
export const nextStop = (trip: PartnerTripView): PartnerStopView | null => orderedStops(trip).find(isPending) ?? null;

export const progress = (trip: PartnerTripView) => {
  const live = trip.stops.filter((s) => s.status !== "CANCELLED");
  const done = live.filter((s) => s.status === "DELIVERED" || s.status === "CONFIRMED").length;
  return { done, total: live.length, left: live.length - done };
};

/** A stop can be navigated to / drawn only when the dispatcher gave it coordinates. */
export const hasPoint = (s: PartnerStopView): s is PartnerStopView & { latitude: number; longitude: number } => s.latitude !== null && s.longitude !== null;

/** Today and recent trips first; a finished trip is shown, but never as something to do. */
export const sortTrips = (trips: PartnerTripView[]): PartnerTripView[] => {
  const rank: Record<DeliveryTripStatus, number> = { ACTIVE: 0, PLANNED: 1, COMPLETED: 2, CANCELLED: 3 };
  return [...trips].sort((a, b) => rank[a.status] - rank[b.status] || (a.serviceDate < b.serviceDate ? 1 : a.serviceDate > b.serviceDate ? -1 : 0));
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
