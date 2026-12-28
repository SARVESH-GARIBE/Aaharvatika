import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

/**
 * GPS live delivery. A DELIVERY_PARTNER runs trips the messwala assigned; the phone shares GPS only while a trip is ACTIVE.
 * Student addresses live on the student's membership of one mess; a partner sees an address only on their own stop.
 */
export const DELIVERY = {
  maxStopsPerTrip: 40,
  /** GPS fixes per upload (the phone queues them while offline and sends them in batches). */
  maxPointsPerBatch: 100,
  /** A position older than this is "stale": shown as such and never used for an ETA. */
  freshLocationSeconds: 120,
  /** A trip still ACTIVE after this long is completed by the server (the messwala can reopen it). */
  tripTimeoutHours: 6,
  /** A fix with a worse accuracy than this (metres) is refused: it says nothing useful about where the partner is. */
  maxAccuracyM: 500,
  /** A device clock ahead of the server by more than this is refused. */
  maxClockSkewSeconds: 120,
  /** A completed trip can be reopened for this long. */
  reopenWithinHours: 12,
  /** Straight-line distance is multiplied by this: roads are longer than the crow flies. */
  etaRoadFactor: 1.3,
  /** The ETA's speed comes from fixes this recent, and only from a moving vehicle. */
  etaSpeedWindowSeconds: 300,
  etaMinSpeedMps: 1.5,
  /** Longer than this is not an estimate worth showing. */
  etaMaxMinutes: 180,
} as const;

/** Student links: secret, hashed in the database, expiring, revocable. A TRACK link never edits an address and vice versa. */
export const DELIVERY_LINKS = {
  trackTtlHours: 24,
  addressTtlHours: 48,
  tokenPattern: /^[A-Za-z0-9_-]{43}$/,
} as const;

export const DELIVERY_PREFERENCES = ["HOME_DELIVERY", "MESS_PICKUP"] as const;
export type DeliveryPreference = (typeof DELIVERY_PREFERENCES)[number];

const trimmed = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => trimmed(max).nullish().transform((v) => (v ? v : null));
const coordinate = (min: number, max: number, what: string) => z.number({ message: `${what} must be a number` }).min(min, `${what} is out of range`).max(max, `${what} is out of range`);

export const latitudeSchema = coordinate(-90, 90, "Latitude");
export const longitudeSchema = coordinate(-180, 180, "Longitude");

/** Indian PIN code: six digits, not starting with 0. */
export const pinCodeSchema = z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a 6-digit PIN code");

export const deliveryAddressSchema = z
  .object({
    preference: z.enum(DELIVERY_PREFERENCES),
    /** Room, flat or address line. */
    line1: optionalText(200),
    area: optionalText(120),
    landmark: optionalText(120),
    city: optionalText(80),
    pinCode: pinCodeSchema.nullish().transform((v) => v ?? null),
    latitude: latitudeSchema.nullish().transform((v) => v ?? null),
    longitude: longitudeSchema.nullish().transform((v) => v ?? null),
    instructions: optionalText(300),
  })
  .superRefine((v, ctx) => {
    if (v.preference === "HOME_DELIVERY") {
      for (const [key, label] of [["line1", "Address line, room or flat"], ["area", "Area"], ["city", "City"], ["pinCode", "PIN code"]] as const) {
        if (!v[key]) ctx.addIssue({ code: "custom", path: [key], message: `${label} is required for home delivery` });
      }
    }
    if ((v.latitude === null) !== (v.longitude === null)) ctx.addIssue({ code: "custom", path: ["latitude"], message: "Give both latitude and longitude, or neither" });
  });
export type DeliveryAddressInput = z.output<typeof deliveryAddressSchema>;

export interface DeliveryAddressResponse extends DeliveryAddressInput {
  studentId: string;
  /** False when nothing has been saved yet (then the preference is MESS_PICKUP and the rest is empty). */
  saved: boolean;
  updatedAt: string | null;
}

const uuid = (what: string) => z.uuid({ message: `Invalid ${what} id` });
const isoDate = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");

export const createTripSchema = z.object({
  partnerMemberId: uuid("delivery partner"),
  mealTypeId: uuid("meal type").nullish().transform((v) => v ?? null),
  serviceDate: isoDate,
  /** Students to deliver to, in the order of the run. Each must have chosen HOME_DELIVERY. */
  studentIds: z.array(uuid("student")).min(1, "Add at least one student").max(DELIVERY.maxStopsPerTrip).refine((a) => new Set(a).size === a.length, "A student can be on a trip once"),
});
export type CreateTripRequest = z.output<typeof createTripSchema>;

export const locationPointSchema = z.object({
  /** Counts up on the phone for each trip: a repeated upload of the same fix changes nothing. */
  clientSeq: z.number().int().min(0).max(10_000_000),
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  accuracyM: z.number().min(0).max(100_000).nullish().transform((v) => v ?? null),
  speedMps: z.number().min(0).max(100).nullish().transform((v) => v ?? null),
  headingDeg: z.number().min(0).max(360).nullish().transform((v) => v ?? null),
  /** When the phone took the fix (ISO 8601). */
  recordedAt: z.iso.datetime({ offset: true }),
});
export const uploadLocationsSchema = z.object({ points: z.array(locationPointSchema).min(1).max(DELIVERY.maxPointsPerBatch) });
export type UploadLocationsRequest = z.output<typeof uploadLocationsSchema>;

export const DELAY_REASONS = ["TRAFFIC", "VEHICLE_ISSUE", "WEATHER", "KITCHEN_DELAY", "CANNOT_FIND_ADDRESS", "STUDENT_UNREACHABLE", "OTHER"] as const;
export type DelayReason = (typeof DELAY_REASONS)[number];
export const reportDelaySchema = z.object({ reason: z.enum(DELAY_REASONS), note: optionalText(300), stopId: uuid("stop").nullish().transform((v) => v ?? null) });
export type ReportDelayRequest = z.output<typeof reportDelaySchema>;

export const tripParamsSchema = z.object({ messId: uuid("mess"), tripId: uuid("trip") });
export const stopParamsSchema = z.object({ messId: uuid("mess"), tripId: uuid("trip"), stopId: uuid("stop") });
export const tripListQuerySchema = z.object({
  status: z.enum(["PLANNED", "ACTIVE", "COMPLETED", "CANCELLED"]).optional(),
  date: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type DeliveryTripStatus = "PLANNED" | "ACTIVE" | "COMPLETED" | "CANCELLED";
export type DeliveryStopStatus = "ASSIGNED" | "DELIVERED" | "CONFIRMED" | "CANCELLED";
export type DeliveryCompletionReason = "ALL_CONFIRMED" | "PARTNER_ENDED" | "TIMEOUT" | "MANUAL";

export interface LastLocation {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  at: string;
  ageSeconds: number;
  /** Older than DELIVERY.freshLocationSeconds: shown as "last seen", never as live. */
  stale: boolean;
}

/** The messwala's view of a stop. */
export interface TripStopView {
  id: string;
  studentId: string;
  studentName: string;
  sequence: number;
  status: DeliveryStopStatus;
  address: string;
  latitude: number | null;
  longitude: number | null;
  instructions: string | null;
  deliveredAt: string | null;
  confirmedAt: string | null;
  confirmedBy: "STUDENT" | "MESSWALA" | null;
}

export interface TripView {
  id: string;
  partnerMemberId: string;
  partnerName: string;
  mealTypeId: string | null;
  serviceDate: string;
  status: DeliveryTripStatus;
  startedAt: string | null;
  endedAt: string | null;
  completionReason: DeliveryCompletionReason | null;
  /** Null until the first accepted GPS fix: never a guess. */
  lastLocation: LastLocation | null;
  stops: TripStopView[];
}
export type TripSummary = Omit<TripView, "stops"> & { stopCount: number; confirmedCount: number };
export interface TripListResponse {
  items: TripSummary[];
}

/** The partner's view of a stop: no student phone, and the address only because it is on their own trip. */
export interface PartnerStopView {
  id: string;
  studentName: string;
  sequence: number;
  status: DeliveryStopStatus;
  address: string;
  latitude: number | null;
  longitude: number | null;
  instructions: string | null;
}
export interface PartnerTripView {
  id: string;
  serviceDate: string;
  status: DeliveryTripStatus;
  startedAt: string | null;
  endedAt: string | null;
  stops: PartnerStopView[];
}

export interface UploadLocationsResponse {
  accepted: number;
  /** Fixes already stored (a retried upload). */
  duplicates: number;
}

export interface DelayView {
  id: string;
  tripId: string;
  stopId: string | null;
  reason: DelayReason;
  note: string | null;
  reportedBy: string;
  createdAt: string;
}

export interface DeliveryPartnerView {
  memberId: string;
  name: string | null;
  email: string | null;
  active: boolean;
}

export interface IssuedLinkResponse {
  /** Shown once. Only its hash is stored. */
  token: string;
  /** Path on the web app the student opens (the dashboard prefixes its own origin). */
  path: string;
  expiresAt: string;
}

export const DELIVERY_PUBLIC_STATUS = ["NOT_STARTED", "ON_THE_WAY", "DELIVERED", "CONFIRMED", "CANCELLED", "ENDED_WITHOUT_DELIVERY"] as const;
export type DeliveryPublicStatus = (typeof DELIVERY_PUBLIC_STATUS)[number];
export const ETA_UNAVAILABLE_REASONS = ["NOT_ON_THE_WAY", "NO_LOCATION", "STALE_LOCATION", "NO_DESTINATION", "OTHER_STOPS_FIRST", "NO_RECENT_SPEED", "TOO_FAR"] as const;
export type EtaUnavailableReason = (typeof ETA_UNAVAILABLE_REASONS)[number];

/**
 * The road line a student sees: from the delivery partner's position to THIS student's own address, and nothing else
 * (never other students' stops). Coordinates are [longitude, latitude] pairs, as GeoJSON and the map libraries use.
 */
export interface StudentRoute {
  coordinates: [number, number][];
  distanceM: number;
}

/**
 * What a student's tracking link shows. Deliberately small: no phone numbers, no other students, no delay reasons or
 * notes, no partner identity. The partner's position appears only while their delivery is on the way AND the fix is fresh.
 */
export interface PublicTrackingView {
  messName: string;
  studentFirstName: string;
  serviceDate: string;
  status: DeliveryPublicStatus;
  /** Deliveries before this one on the run (only while on the way). */
  stopsAhead: number | null;
  partnerLocation: { latitude: number; longitude: number; ageSeconds: number } | null;
  destination: { latitude: number; longitude: number } | null;
  /** Always an estimate. Null (with a reason) whenever it could not be honest. */
  eta: { minutes: number; approximate: true; /** How the distance was found. Absent in answers from older servers. */ method?: "ROAD" | "STRAIGHT_LINE" } | null;
  etaUnavailableReason: EtaUnavailableReason | null;
  canConfirm: boolean;
  confirmedAt: string | null;
  expiresAt: string;
  /**
   * The road from the partner to this student's address, when the server has a routing server and the delivery is next with
   * a fresh position. Null (or absent, from an older server): the client draws no road and invents no time.
   */
  route?: StudentRoute | null;
}

/** GET /student/messes/:messId/delivery: the signed-in student's own current delivery, or null when none is planned. */
export interface StudentDeliveryResponse {
  delivery: (Omit<PublicTrackingView, "expiresAt"> & { stopId: string }) | null;
}

/** One stop on the route still to be driven. `etaMinutes` is cumulative from now; null when no honest time exists. */
export interface TripRouteStop {
  stopId: string;
  sequence: number;
  etaMinutes: number | null;
  /** Road distance from the previous point on the route (the partner, or the stop before). */
  legDistanceM: number | null;
}

/**
 * The remaining road for one trip, as the Messwala dashboard and the delivery partner's phone draw it. Computed once,
 * on the server, so every screen shows the same line and the same times the student sees for the next stop.
 * GET /:messId/delivery/trips/:tripId/route (Messwala) and GET /:messId/delivery/my/trips/:tripId/route (the partner's own trip).
 */
export interface TripRouteView {
  /** Where the line starts: the partner's fresh position, or (no fresh position) the first remaining stop. */
  from: "POSITION" | "FIRST_STOP";
  position: { latitude: number; longitude: number; ageSeconds: number } | null;
  /** null: no routing server, no answer, or fewer than two points. The clients then draw a straight guide, with no time. */
  route: { coordinates: [number, number][]; distanceM: number; durationS: number } | null;
  stops: TripRouteStop[];
  /** More stops remained than one route request can hold, so the line and the times cover only the first ones. */
  truncated: boolean;
}

export interface ConfirmReceiptResponse {
  confirmed: true;
  /** True when it was already confirmed: nothing changed. */
  alreadyConfirmed: boolean;
  confirmedAt: string;
}

export interface PublicAddressView {
  messName: string;
  studentFirstName: string;
  address: DeliveryAddressInput;
  saved: boolean;
  expiresAt: string;
}
