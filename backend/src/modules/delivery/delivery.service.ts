import {
  DELIVERY,
  type CreateTripRequest,
  type DelayView,
  type DeliveryAddressInput,
  type DeliveryAddressResponse,
  type DeliveryPartnerView,
  type LastLocation,
  type PartnerTripView,
  type ReportDelayRequest,
  type TripListResponse,
  type TripStopView,
  type TripView,
  type UploadLocationsRequest,
  type UploadLocationsResponse,
} from "@aaharvatika/shared";
import { recentMovingSpeed } from "./eta.js";
import { GPS_LIMITS } from "./limits.js";
import { MAX_ROUTE_POINTS, type RoadRouter } from "./road-router.js";
import type { TripRouteView } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";

/**
 * GPS live delivery. Every method takes the TENANT (mess and membership proven by requireMessAccess); nothing here
 * reads a mess or partner id from a request body. Partner methods additionally check the trip is THEIR trip.
 *
 * Rules kept in one place:
 *  - GPS is accepted only while the trip is ACTIVE, from its own partner, and never invented: a trip with no fix has
 *    no location.
 *  - A trip ends (a) when every stop is CONFIRMED, (b) when the partner ends it, (c) by the server after
 *    DELIVERY.tripTimeoutHours, or (d) by the messwala. (c) and (d) can be reopened for DELIVERY.reopenWithinHours.
 *  - A stop copies the student's address when assigned; the partner only ever sees that copy, only on their own trip.
 */

const num = (d: Prisma.Decimal | null): number | null => (d === null ? null : Number(d));
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const HOUR = 3_600_000;
const NOT_FOUND = (what: string) => AppError.notFound(`${what} not found`);
const STATE = (message: string) => AppError.conflict("DELIVERY_STATE", message);

const addressText = (a: { line1: string | null; area: string | null; landmark: string | null; city: string | null; pinCode: string | null }) =>
  [a.line1, a.landmark ? `Near ${a.landmark}` : null, a.area, [a.city, a.pinCode].filter(Boolean).join(" ")].filter((x) => x && x.length > 0).join(", ");

type TripRow = Prisma.DeliveryTripGetPayload<{ include: { stops: { include: { member: { include: { user: { select: { name: true } } } } } }; partner: { include: { user: { select: { name: true } } } } } }>;
const tripInclude = {
  partner: { include: { user: { select: { name: true } } } },
  stops: { orderBy: { sequence: "asc" as const }, include: { member: { include: { user: { select: { name: true } } } } } },
} satisfies Prisma.DeliveryTripInclude;

export function createDeliveryService(prisma: PrismaClient, options: { clock?: () => Date; /** Road routes from our own routing server. Absent: no route is drawn and no road time is shown. */ roadRouter?: RoadRouter } = {}) {
  const now = () => options.clock?.() ?? new Date();

  function lastLocation(t: { lastLatitude: Prisma.Decimal | null; lastLongitude: Prisma.Decimal | null; lastAccuracyM: number | null; lastLocationAt: Date | null }, at: Date): LastLocation | null {
    if (t.lastLatitude === null || t.lastLongitude === null || t.lastLocationAt === null) return null;
    const ageSeconds = Math.max(0, Math.round((at.getTime() - t.lastLocationAt.getTime()) / 1000));
    return { latitude: Number(t.lastLatitude), longitude: Number(t.lastLongitude), accuracyM: t.lastAccuracyM, at: t.lastLocationAt.toISOString(), ageSeconds, stale: ageSeconds > DELIVERY.freshLocationSeconds };
  }

  const stopView = (s: TripRow["stops"][number]): TripStopView => ({
    id: s.id,
    studentId: s.memberId,
    studentName: s.member.displayName ?? s.member.user.name,
    sequence: s.sequence,
    status: s.status,
    address: s.destAddress,
    latitude: num(s.destLat),
    longitude: num(s.destLng),
    instructions: s.instructions,
    deliveredAt: s.deliveredAt?.toISOString() ?? null,
    confirmedAt: s.confirmedAt?.toISOString() ?? null,
    confirmedBy: s.confirmedBy === "STUDENT" || s.confirmedBy === "MESSWALA" ? s.confirmedBy : null,
  });

  const tripView = (t: TripRow, at: Date): TripView => ({
    id: t.id,
    partnerMemberId: t.partnerMemberId,
    partnerName: t.partner.user.name,
    mealTypeId: t.mealTypeId,
    serviceDate: dateOnly(t.serviceDate),
    status: t.status,
    startedAt: t.startedAt?.toISOString() ?? null,
    endedAt: t.endedAt?.toISOString() ?? null,
    completionReason: t.completionReason,
    lastLocation: t.status === "ACTIVE" ? lastLocation(t, at) : null,
    stops: t.stops.map(stopView),
  });

  /** A partner sees their own stops only, never a phone, and nothing about the other students' status beyond their own stop. */
  const partnerView = (t: TripRow): PartnerTripView => ({
    id: t.id,
    serviceDate: dateOnly(t.serviceDate),
    status: t.status,
    startedAt: t.startedAt?.toISOString() ?? null,
    endedAt: t.endedAt?.toISOString() ?? null,
    stops: t.stops.map((s) => ({ id: s.id, studentName: s.member.displayName ?? s.member.user.name, sequence: s.sequence, status: s.status, address: s.destAddress, latitude: num(s.destLat), longitude: num(s.destLng), instructions: s.instructions })),
  });

  /** Completes ACTIVE trips past their timeout (TIMEOUT). Cheap and idempotent; called before reads and by a scheduler. */
  async function completeTimedOutTrips(messId?: string): Promise<number> {
    const at = now();
    const r = await prisma.deliveryTrip.updateMany({
      where: { status: "ACTIVE", timeoutAt: { lte: at }, ...(messId ? { messId } : {}) },
      data: { status: "COMPLETED", endedAt: at, completionReason: "TIMEOUT" },
    });
    return r.count;
  }

  /**
   * Deletes the GPS trail of trips that ended more than `locationRetentionDays` ago, and forgets their "last seen"
   * position. Only COMPLETED and CANCELLED trips are touched: a trip that is running, planned, or can still be reopened
   * (it is reopened within `reopenWithinHours`, far inside the retention time) keeps its trail. Deletes in small batches so
   * a large backlog never holds a long lock, and is safe to run from several servers at once.
   */
  async function purgeOldLocationPoints(): Promise<{ points: number; trips: number }> {
    const cutoff = new Date(now().getTime() - GPS_LIMITS.locationRetentionDays * 24 * 3_600_000);
    let points = 0;
    for (;;) {
      const n = await prisma.$executeRaw`
        DELETE FROM delivery_location_points WHERE id IN (
          SELECT p.id FROM delivery_location_points p JOIN delivery_trips t ON t.id = p.trip_id
          WHERE t.status IN ('COMPLETED', 'CANCELLED') AND COALESCE(t.ended_at, t.started_at, t.created_at) < ${cutoff}
          LIMIT 5000)`;
      points += n;
      if (n < 5000) break;
    }
    const trips = await prisma.$executeRaw`
      UPDATE delivery_trips SET last_latitude = NULL, last_longitude = NULL, last_accuracy_m = NULL, last_location_at = NULL
      WHERE status IN ('COMPLETED', 'CANCELLED') AND last_location_at IS NOT NULL AND COALESCE(ended_at, started_at, created_at) < ${cutoff}`;
    return { points, trips };
  }

  /**
   * The remaining road for a trip (see TripRouteView). `phone` is the partner's own position as their phone reports it
   * (used for that one answer only, never stored); otherwise the newest accepted fix counts, if it is fresh.
   */
  async function routeFor(trip: TripRow, phone: { latitude: number; longitude: number } | null): Promise<TripRouteView> {
    const at = now();
    const remaining = trip.stops.filter((s) => s.status === "ASSIGNED" && s.destLat !== null && s.destLng !== null).map((s) => ({ id: s.id, sequence: s.sequence, latitude: Number(s.destLat), longitude: Number(s.destLng) }));
    let position: TripRouteView["position"] = null;
    if (trip.status === "ACTIVE") {
      if (phone) position = { ...phone, ageSeconds: 0 };
      else if (trip.lastLatitude !== null && trip.lastLongitude !== null && trip.lastLocationAt !== null) {
        const age = Math.max(0, Math.round((at.getTime() - trip.lastLocationAt.getTime()) / 1000));
        if (age <= DELIVERY.freshLocationSeconds) position = { latitude: Number(trip.lastLatitude), longitude: Number(trip.lastLongitude), ageSeconds: age };
      }
    }
    const room = MAX_ROUTE_POINTS - (position ? 1 : 0);
    const used = remaining.slice(0, room);
    const truncated = remaining.length > used.length;
    const points = [...(position ? [position] : []), ...used];
    const base: TripRouteView = { from: position ? "POSITION" : "FIRST_STOP", position, route: null, stops: used.map((s) => ({ stopId: s.id, sequence: s.sequence, etaMinutes: null, legDistanceM: null })), truncated };
    if (!options.roadRouter || points.length < 2) return base;
    const road = await options.roadRouter(points).catch(() => null);
    if (!road) return base;
    const recent = position
      ? await prisma.deliveryLocationPoint.findMany({
          where: { tripId: trip.id, messId: trip.messId, recordedAt: { gte: new Date(at.getTime() - DELIVERY.etaSpeedWindowSeconds * 1000) } },
          select: { speedMps: true, recordedAt: true },
          orderBy: { recordedAt: "desc" },
          take: 20,
        })
      : [];
    const speed = recentMovingSpeed(recent, at);
    // The same rule the student's page uses for the next stop: never more hopeful than the road's own time, and slower if
    // the partner has been moving slower. Later stops add the road's own time for each further leg.
    const offset = position ? 0 : 1; // without a position, leg 0 is stop 1 -> stop 2
    let cumulative = 0;
    const stops = used.map((s, i) => {
      const leg = road.legs[i - offset];
      const legDistanceM = leg ? Math.round(leg.distanceM) : null;
      if (!position || !leg || road.legs.length !== points.length - 1) return { stopId: s.id, sequence: s.sequence, etaMinutes: null, legDistanceM };
      const seconds = i === 0 && speed !== null ? Math.max(leg.durationS, leg.distanceM / speed) : leg.durationS;
      cumulative += seconds;
      return { stopId: s.id, sequence: s.sequence, etaMinutes: Math.max(1, Math.ceil(cumulative / 60)), legDistanceM };
    });
    return { from: base.from, position, route: { coordinates: road.coordinates, distanceM: Math.round(road.distanceM), durationS: Math.round(road.durationS) }, stops, truncated };
  }

  const loadTrip = async (messId: string, tripId: string): Promise<TripRow> => {
    const t = await prisma.deliveryTrip.findFirst({ where: { id: tripId, messId }, include: tripInclude });
    if (!t) throw NOT_FOUND("Trip");
    return t;
  };

  /** The partner's own trip: someone else's trip is "not found", exactly like a trip that does not exist. */
  const loadOwnTrip = async (tenant: TenantContext, tripId: string): Promise<TripRow> => {
    const t = await loadTrip(tenant.messId, tripId);
    if (t.partnerMemberId !== tenant.membershipId) throw NOT_FOUND("Trip");
    return t;
  };

  /** Ends the trip if every live stop is confirmed. Returns whether it did. */
  async function autoCompleteIfDone(tx: Prisma.TransactionClient, messId: string, tripId: string, at: Date): Promise<boolean> {
    const open = await tx.deliveryStop.count({ where: { messId, tripId, status: { in: ["ASSIGNED", "DELIVERED"] } } });
    const confirmed = await tx.deliveryStop.count({ where: { messId, tripId, status: "CONFIRMED" } });
    if (open > 0 || confirmed === 0) return false;
    const r = await tx.deliveryTrip.updateMany({ where: { id: tripId, messId, status: "ACTIVE" }, data: { status: "COMPLETED", endedAt: at, completionReason: "ALL_CONFIRMED" } });
    return r.count === 1;
  }

  return {
    completeTimedOutTrips,
    purgeOldLocationPoints,

    /** The remaining road for one of the mess's trips (Messwala dashboard). */
    async tripRoute(tenant: TenantContext, tripId: string): Promise<TripRouteView> {
      return routeFor(await loadTrip(tenant.messId, tripId), null);
    },
    /** The partner's own trip. `phone`: where their phone says they are right now, if it said. */
    async myTripRoute(tenant: TenantContext, tripId: string, phone: { latitude: number; longitude: number } | null): Promise<TripRouteView> {
      return routeFor(await loadOwnTrip(tenant, tripId), phone);
    },

    // ── Student delivery address (messwala) ─────────────────────────────────────────────────────────────────────
    async getAddress(tenant: TenantContext, studentId: string): Promise<DeliveryAddressResponse> {
      const m = await prisma.messMember.findFirst({ where: { id: studentId, messId: tenant.messId, role: "STUDENT" }, select: { id: true } });
      if (!m) throw NOT_FOUND("Student");
      const a = await prisma.studentDeliveryAddress.findUnique({ where: { messId_memberId: { messId: tenant.messId, memberId: studentId } } });
      if (!a) return { studentId, saved: false, updatedAt: null, preference: "MESS_PICKUP", line1: null, area: null, landmark: null, city: null, pinCode: null, latitude: null, longitude: null, instructions: null };
      return { studentId, saved: true, updatedAt: a.updatedAt.toISOString(), preference: a.preference, line1: a.line1, area: a.area, landmark: a.landmark, city: a.city, pinCode: a.pinCode, latitude: num(a.latitude), longitude: num(a.longitude), instructions: a.instructions };
    },

    async setAddress(tenant: TenantContext, studentId: string, input: DeliveryAddressInput, actor: Actor): Promise<DeliveryAddressResponse> {
      const m = await prisma.messMember.findFirst({ where: { id: studentId, messId: tenant.messId, role: "STUDENT" }, select: { id: true } });
      if (!m) throw NOT_FOUND("Student");
      const data = { preference: input.preference, line1: input.line1, area: input.area, landmark: input.landmark, city: input.city, pinCode: input.pinCode, latitude: input.latitude, longitude: input.longitude, instructions: input.instructions, updatedBy: actor.userId };
      await prisma.$transaction(async (tx) => {
        await tx.studentDeliveryAddress.upsert({
          where: { messId_memberId: { messId: tenant.messId, memberId: studentId } },
          create: { messId: tenant.messId, memberId: studentId, ...data },
          update: data,
        });
        await recordAudit(tx, { action: "delivery_address.updated", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_address", targetId: studentId, metadata: { preference: input.preference }, ipAddress: actor.ipAddress });
      });
      return this.getAddress(tenant, studentId);
    },

    // ── Partners ────────────────────────────────────────────────────────────────────────────────────────────────
    async listPartners(tenant: TenantContext): Promise<{ items: DeliveryPartnerView[] }> {
      const rows = await prisma.messMember.findMany({ where: { messId: tenant.messId, role: "DELIVERY_PARTNER", wrongNumberAt: null }, include: { user: { select: { name: true, email: true } } }, orderBy: { createdAt: "asc" } });
      return { items: rows.map((r) => ({ memberId: r.id, name: r.user.name, email: r.user.email, active: r.deactivatedAt === null })) };
    },

    // ── Trips (messwala) ────────────────────────────────────────────────────────────────────────────────────────
    async createTrip(tenant: TenantContext, input: CreateTripRequest, actor: Actor): Promise<TripView> {
      const partner = await prisma.messMember.findFirst({ where: { id: input.partnerMemberId, messId: tenant.messId, role: "DELIVERY_PARTNER", deactivatedAt: null, wrongNumberAt: null }, select: { id: true } });
      if (!partner) throw AppError.badRequest("Choose an active delivery partner of this mess");
      if (input.mealTypeId) {
        const mt = await prisma.mealType.findFirst({ where: { id: input.mealTypeId, messId: tenant.messId }, select: { id: true } });
        if (!mt) throw AppError.badRequest("Choose a meal type of this mess");
      }
      const students = await prisma.messMember.findMany({
        where: { id: { in: input.studentIds }, messId: tenant.messId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null },
        include: { user: { select: { name: true } }, deliveryAddress: true },
      });
      const byId = new Map(students.map((s) => [s.id, s]));
      const problems: string[] = [];
      for (const id of input.studentIds) {
        const s = byId.get(id);
        if (!s) problems.push("A student is not an active student of this mess");
        else if (!s.deliveryAddress || s.deliveryAddress.preference !== "HOME_DELIVERY") problems.push(`${s.displayName ?? s.user.name} has not chosen home delivery`);
      }
      if (problems.length > 0) throw AppError.badRequest([...new Set(problems)].join("; "));
      const id = await prisma.$transaction(async (tx) => {
        const trip = await tx.deliveryTrip.create({ data: { messId: tenant.messId, partnerMemberId: partner.id, mealTypeId: input.mealTypeId, serviceDate: new Date(`${input.serviceDate}T00:00:00.000Z`), createdBy: actor.userId } });
        let sequence = 1;
        for (const sid of input.studentIds) {
          const a = byId.get(sid)!.deliveryAddress!;
          await tx.deliveryStop.create({
            data: { messId: tenant.messId, tripId: trip.id, memberId: sid, sequence: sequence++, destAddress: addressText(a), destLat: a.latitude, destLng: a.longitude, instructions: a.instructions },
          });
        }
        await recordAudit(tx, { action: "delivery_trip.created", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: trip.id, metadata: { stops: input.studentIds.length, serviceDate: input.serviceDate }, ipAddress: actor.ipAddress });
        return trip.id;
      });
      return tripView(await loadTrip(tenant.messId, id), now());
    },

    async listTrips(tenant: TenantContext, q: { status?: string | undefined; date?: string | undefined; limit: number }): Promise<TripListResponse> {
      await completeTimedOutTrips(tenant.messId);
      const rows = await prisma.deliveryTrip.findMany({
        where: { messId: tenant.messId, ...(q.status ? { status: q.status as TripRow["status"] } : {}), ...(q.date ? { serviceDate: new Date(`${q.date}T00:00:00.000Z`) } : {}) },
        include: tripInclude,
        orderBy: [{ serviceDate: "desc" }, { createdAt: "desc" }],
        take: q.limit,
      });
      const at = now();
      return { items: rows.map((t) => { const { stops, ...rest } = tripView(t, at); return { ...rest, stopCount: stops.filter((s) => s.status !== "CANCELLED").length, confirmedCount: stops.filter((s) => s.status === "CONFIRMED").length }; }) };
    },

    async getTrip(tenant: TenantContext, tripId: string): Promise<TripView> {
      await completeTimedOutTrips(tenant.messId);
      return tripView(await loadTrip(tenant.messId, tripId), now());
    },

    async cancelTrip(tenant: TenantContext, tripId: string, actor: Actor): Promise<TripView> {
      const at = now();
      await prisma.$transaction(async (tx) => {
        const r = await tx.deliveryTrip.updateMany({ where: { id: tripId, messId: tenant.messId, status: { in: ["PLANNED", "ACTIVE"] } }, data: { status: "CANCELLED", endedAt: at, completionReason: null } });
        if (r.count === 0) {
          await loadTrip(tenant.messId, tripId);
          throw STATE("Only a planned or running trip can be cancelled");
        }
        await tx.deliveryStop.updateMany({ where: { tripId, messId: tenant.messId, status: { in: ["ASSIGNED", "DELIVERED"] } }, data: { status: "CANCELLED", deliveredAt: null } });
        await recordAudit(tx, { action: "delivery_trip.cancelled", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, ipAddress: actor.ipAddress });
      });
      return tripView(await loadTrip(tenant.messId, tripId), now());
    },

    /** Manual recovery: the messwala ends a running trip (a phone died, the partner forgot). */
    async completeTrip(tenant: TenantContext, tripId: string, actor: Actor): Promise<TripView> {
      const at = now();
      await prisma.$transaction(async (tx) => {
        const r = await tx.deliveryTrip.updateMany({ where: { id: tripId, messId: tenant.messId, status: "ACTIVE" }, data: { status: "COMPLETED", endedAt: at, completionReason: "MANUAL" } });
        if (r.count === 0) {
          await loadTrip(tenant.messId, tripId);
          throw STATE("Only a running trip can be completed");
        }
        await recordAudit(tx, { action: "delivery_trip.completed", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, metadata: { reason: "MANUAL" }, ipAddress: actor.ipAddress });
      });
      return tripView(await loadTrip(tenant.messId, tripId), now());
    },

    /** A trip the server timed out, or the messwala ended early, can be reopened for a while; GPS then resumes. */
    async reopenTrip(tenant: TenantContext, tripId: string, actor: Actor): Promise<TripView> {
      const at = now();
      const t = await loadTrip(tenant.messId, tripId);
      if (t.status !== "COMPLETED" || !t.endedAt || (t.completionReason !== "TIMEOUT" && t.completionReason !== "MANUAL" && t.completionReason !== "PARTNER_ENDED")) throw STATE("Only a trip that ended early can be reopened");
      if (at.getTime() - t.endedAt.getTime() > DELIVERY.reopenWithinHours * HOUR) throw STATE("This trip ended too long ago to reopen");
      try {
        await prisma.$transaction(async (tx) => {
          await tx.deliveryTrip.update({ where: { id: tripId }, data: { status: "ACTIVE", endedAt: null, completionReason: null, timeoutAt: new Date(at.getTime() + DELIVERY.tripTimeoutHours * HOUR) } });
          await recordAudit(tx, { action: "delivery_trip.reopened", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, ipAddress: actor.ipAddress });
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw STATE("This partner already has a running trip");
        throw e;
      }
      return tripView(await loadTrip(tenant.messId, tripId), now());
    },

    /** Manual recovery: the messwala confirms a stop the student could not (or did not) confirm. */
    async confirmStop(tenant: TenantContext, tripId: string, stopId: string, actor: Actor): Promise<TripView> {
      const at = now();
      await prisma.$transaction(async (tx) => {
        const r = await tx.deliveryStop.updateMany({ where: { id: stopId, tripId, messId: tenant.messId, status: { in: ["ASSIGNED", "DELIVERED"] } }, data: { status: "CONFIRMED", confirmedAt: at, confirmedBy: "MESSWALA" } });
        if (r.count === 0) {
          const s = await tx.deliveryStop.findFirst({ where: { id: stopId, tripId, messId: tenant.messId }, select: { id: true } });
          if (!s) throw NOT_FOUND("Stop");
          throw STATE("This stop is already confirmed or cancelled");
        }
        await tx.deliveryStop.updateMany({ where: { id: stopId, deliveredAt: null }, data: { deliveredAt: at } });
        await recordAudit(tx, { action: "delivery_stop.confirmed", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_stop", targetId: stopId, metadata: { by: "MESSWALA" }, ipAddress: actor.ipAddress });
        await autoCompleteIfDone(tx, tenant.messId, tripId, at);
      });
      return tripView(await loadTrip(tenant.messId, tripId), now());
    },

    /** Delay reports, newest first. Messwala only: a partner or a student never reads them. */
    async listDelays(tenant: TenantContext, tripId: string): Promise<{ items: DelayView[] }> {
      await loadTrip(tenant.messId, tripId);
      const rows = await prisma.deliveryDelay.findMany({ where: { messId: tenant.messId, tripId }, orderBy: { createdAt: "desc" } });
      return { items: rows.map((d) => ({ id: d.id, tripId: d.tripId, stopId: d.stopId, reason: d.reason as DelayView["reason"], note: d.note, reportedBy: d.reportedBy, createdAt: d.createdAt.toISOString() })) };
    },

    // ── Partner (their own trips only) ──────────────────────────────────────────────────────────────────────────
    async myTrips(tenant: TenantContext): Promise<{ items: PartnerTripView[] }> {
      await completeTimedOutTrips(tenant.messId);
      const since = new Date(now().getTime() - 2 * 24 * HOUR);
      const rows = await prisma.deliveryTrip.findMany({
        where: { messId: tenant.messId, partnerMemberId: tenant.membershipId, status: { in: ["PLANNED", "ACTIVE", "COMPLETED"] }, serviceDate: { gte: new Date(dateOnly(since) + "T00:00:00.000Z") } },
        include: tripInclude,
        orderBy: [{ serviceDate: "desc" }, { createdAt: "desc" }],
        take: 20,
      });
      return { items: rows.map(partnerView) };
    },

    async myTrip(tenant: TenantContext, tripId: string): Promise<PartnerTripView> {
      await completeTimedOutTrips(tenant.messId);
      return partnerView(await loadOwnTrip(tenant, tripId));
    },

    async startTrip(tenant: TenantContext, tripId: string, actor: Actor): Promise<PartnerTripView> {
      const at = now();
      await loadOwnTrip(tenant, tripId);
      try {
        await prisma.$transaction(async (tx) => {
          const r = await tx.deliveryTrip.updateMany({
            where: { id: tripId, messId: tenant.messId, partnerMemberId: tenant.membershipId, status: "PLANNED" },
            data: { status: "ACTIVE", startedAt: at, timeoutAt: new Date(at.getTime() + DELIVERY.tripTimeoutHours * HOUR) },
          });
          if (r.count === 0) throw STATE("Only a planned trip can be started");
          await recordAudit(tx, { action: "delivery_trip.started", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, ipAddress: actor.ipAddress });
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw STATE("You already have a running trip. End it before starting another");
        throw e;
      }
      return partnerView(await loadOwnTrip(tenant, tripId));
    },

    async endTrip(tenant: TenantContext, tripId: string, actor: Actor): Promise<PartnerTripView> {
      const at = now();
      await loadOwnTrip(tenant, tripId);
      await prisma.$transaction(async (tx) => {
        const r = await tx.deliveryTrip.updateMany({ where: { id: tripId, messId: tenant.messId, partnerMemberId: tenant.membershipId, status: "ACTIVE" }, data: { status: "COMPLETED", endedAt: at, completionReason: "PARTNER_ENDED" } });
        if (r.count === 0) throw STATE("Only a running trip can be ended");
        await recordAudit(tx, { action: "delivery_trip.completed", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, metadata: { reason: "PARTNER_ENDED" }, ipAddress: actor.ipAddress });
      });
      return partnerView(await loadOwnTrip(tenant, tripId));
    },

    /**
     * GPS upload. Only for the partner's own ACTIVE trip; a fix is refused (not stored) when it is from the future,
     * older than the trip's start, or too inaccurate. Repeating a clientSeq changes nothing.
     */
    async uploadLocations(tenant: TenantContext, tripId: string, input: UploadLocationsRequest): Promise<UploadLocationsResponse> {
      const at = now();
      await completeTimedOutTrips(tenant.messId);
      const trip = await loadOwnTrip(tenant, tripId);
      if (trip.status !== "ACTIVE" || !trip.startedAt) throw STATE("Location is only shared while the trip is running");
      const earliest = trip.startedAt.getTime() - DELIVERY.maxClockSkewSeconds * 1000;
      const latest = at.getTime() + DELIVERY.maxClockSkewSeconds * 1000;
      const usable = input.points.filter((p) => {
        const t = new Date(p.recordedAt).getTime();
        return t >= earliest && t <= latest && (p.accuracyM === null || p.accuracyM <= DELIVERY.maxAccuracyM);
      });
      if (usable.length === 0) throw AppError.badRequest("None of these locations can be used: they are too old, too far in the future, or too inaccurate");
      const inserted = await prisma.deliveryLocationPoint.createManyAndReturn({
        data: usable.map((p) => ({ messId: tenant.messId, tripId, clientSeq: p.clientSeq, latitude: p.latitude, longitude: p.longitude, accuracyM: p.accuracyM, speedMps: p.speedMps, headingDeg: p.headingDeg, recordedAt: new Date(p.recordedAt) })),
        skipDuplicates: true,
        select: { clientSeq: true },
      });
      const newest = [...usable].sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime())[0]!;
      // Move the "last seen" position forward only: a delayed batch must not drag the partner backwards.
      await prisma.$executeRaw`UPDATE delivery_trips SET last_latitude = ${newest.latitude}, last_longitude = ${newest.longitude}, last_accuracy_m = ${newest.accuracyM}, last_location_at = ${new Date(newest.recordedAt)}
        WHERE id = ${tripId}::uuid AND mess_id = ${tenant.messId}::uuid AND status = 'ACTIVE' AND (last_location_at IS NULL OR last_location_at < ${new Date(newest.recordedAt)})`;
      return { accepted: inserted.length, duplicates: usable.length - inserted.length };
    },

    async markDelivered(tenant: TenantContext, tripId: string, stopId: string, actor: Actor): Promise<PartnerTripView> {
      const at = now();
      const trip = await loadOwnTrip(tenant, tripId);
      if (trip.status !== "ACTIVE") throw STATE("Start the trip before marking a delivery");
      await prisma.$transaction(async (tx) => {
        const r = await tx.deliveryStop.updateMany({ where: { id: stopId, tripId, messId: tenant.messId, status: "ASSIGNED" }, data: { status: "DELIVERED", deliveredAt: at } });
        if (r.count === 0) {
          const s = await tx.deliveryStop.findFirst({ where: { id: stopId, tripId, messId: tenant.messId }, select: { id: true } });
          if (!s) throw NOT_FOUND("Stop");
          throw STATE("This stop is already delivered or cancelled");
        }
        await recordAudit(tx, { action: "delivery_stop.delivered", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_stop", targetId: stopId, ipAddress: actor.ipAddress });
      });
      return partnerView(await loadOwnTrip(tenant, tripId));
    },

    async reportDelay(tenant: TenantContext, tripId: string, input: ReportDelayRequest, actor: Actor): Promise<{ id: string }> {
      const trip = await loadOwnTrip(tenant, tripId);
      if (trip.status !== "ACTIVE") throw STATE("Delays can be reported while the trip is running");
      if (input.stopId && !trip.stops.some((s) => s.id === input.stopId)) throw NOT_FOUND("Stop");
      return prisma.$transaction(async (tx) => {
        const d = await tx.deliveryDelay.create({ data: { messId: tenant.messId, tripId, stopId: input.stopId, reason: input.reason, note: input.note, reportedBy: actor.userId }, select: { id: true } });
        await recordAudit(tx, { action: "delivery_delay.reported", actorUserId: actor.userId, messId: tenant.messId, targetType: "delivery_trip", targetId: tripId, metadata: { reason: input.reason }, ipAddress: actor.ipAddress });
        return d;
      });
    },
  };
}
export type DeliveryService = ReturnType<typeof createDeliveryService>;
