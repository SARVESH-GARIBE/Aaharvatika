import type { DelayReason, DeliveryPublicStatus, DeliveryStopStatus, DeliveryTripStatus, EtaUnavailableReason } from "@aaharvatika/shared";
import type { BadgeTone } from "../../components/ui/Badge";

export const TRIP_STATUS: Record<DeliveryTripStatus, { label: string; tone: BadgeTone }> = {
  PLANNED: { label: "Planned", tone: "neutral" },
  ACTIVE: { label: "On the road", tone: "brand" },
  COMPLETED: { label: "Completed", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
};

export const STOP_STATUS: Record<DeliveryStopStatus, { label: string; tone: BadgeTone }> = {
  ASSIGNED: { label: "Waiting", tone: "neutral" },
  DELIVERED: { label: "Delivered, not confirmed", tone: "warning" },
  CONFIRMED: { label: "Received", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
};

export const DELAY_LABEL: Record<DelayReason, string> = {
  TRAFFIC: "Traffic",
  VEHICLE_ISSUE: "Vehicle problem",
  WEATHER: "Weather",
  KITCHEN_DELAY: "Food was not ready",
  CANNOT_FIND_ADDRESS: "Cannot find the address",
  STUDENT_UNREACHABLE: "Student not reachable",
  OTHER: "Other",
};

/** What the student is told. Short and plain: the page is read on a phone, usually while waiting. */
export const PUBLIC_STATUS: Record<DeliveryPublicStatus, { title: string; body: string; tone: "info" | "success" | "warning" | "error" }> = {
  NOT_STARTED: { title: "Your delivery is planned", body: "The delivery has not left yet. This page updates by itself once it is on the way.", tone: "info" },
  ON_THE_WAY: { title: "Your food is on the way", body: "", tone: "info" },
  DELIVERED: { title: "Your food has been delivered", body: "Please confirm that you received it.", tone: "success" },
  CONFIRMED: { title: "Thank you, you have received it", body: "Your delivery is complete.", tone: "success" },
  CANCELLED: { title: "This delivery was cancelled", body: "Contact your mess if you were expecting food.", tone: "warning" },
  ENDED_WITHOUT_DELIVERY: { title: "This delivery run has ended", body: "It ended before reaching you. Contact your mess.", tone: "warning" },
};

export const ETA_REASON: Record<EtaUnavailableReason, string> = {
  NOT_ON_THE_WAY: "",
  NO_LOCATION: "Waiting for the delivery partner's first location.",
  STALE_LOCATION: "The partner's location was not updated recently, so no time can be shown.",
  NO_DESTINATION: "Your address has no map location, so a time cannot be estimated.",
  OTHER_STOPS_FIRST: "Other deliveries come first. A time will show when you are next.",
  NO_RECENT_SPEED: "The partner is not moving at the moment, so a time cannot be estimated.",
  TOO_FAR: "You are still far away, so a time is not shown yet.",
};

/** A Google Maps link for a point (opens the maps app on a phone). No data is sent anywhere until it is tapped. */
export const mapsLink = (latitude: number, longitude: number) => `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
