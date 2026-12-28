import { createHash, randomBytes } from "node:crypto";
import {
  DELIVERY,
  DELIVERY_LINKS,
  type ConfirmReceiptResponse,
  type StudentDeliveryResponse,
  type DeliveryAddressInput,
  type DeliveryPublicStatus,
  type IssuedLinkResponse,
  type PublicAddressView,
  type PublicTrackingView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma, type DeliveryLinkKind } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { estimateEta } from "./eta.js";
import type { StudentRoute } from "@aaharvatika/shared";
import type { RoadRouter } from "./road-router.js";
import type { RoadDistance } from "./osrm.js";

/**
 * Secret links for STUDENTS. The link is the only proof, so, exactly like staff invitations:
 *  - only a SHA-256 of the token is stored (with the link kind mixed in, so a hash of one kind can never match the other);
 *  - it is shown once, when the messwala issues it; issuing a new one revokes the old;
 *  - it expires, and the messwala can revoke it. A missing, revoked or never-issued token all answer the same 404;
 *  - a TRACK link is bound to ONE stop of ONE student (read status, confirm receipt) and can change nothing else;
 *  - an ADDRESS link is bound to one student and edits only that student's own address. It shows no trip.
 * Nothing in a request chooses the student, stop or mess: the link row does.
 */

const HOUR = 3_600_000;
const hashToken = (kind: DeliveryLinkKind, token: string) => createHash("sha256").update(`delivery-link:${kind}:${token}`, "utf8").digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const INVALID = () => AppError.notFound("This link is not valid. Ask your mess for a new one");
const EXPIRED = () => new AppError(410, "LINK_EXPIRED", "This link has expired. Ask your mess for a new one");
const STATE = (message: string) => AppError.conflict("DELIVERY_STATE", message);
const num = (d: Prisma.Decimal | null): number | null => (d === null ? null : Number(d));
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

export function createDeliveryLinksService(prisma: PrismaClient, options: { clock?: () => Date; /** Road distance from a routing server (OSRM). Absent: straight-line estimate only. */ roadDistance?: RoadDistance; /** Road route (line, distance, time) from our own routing server. Preferred over roadDistance. */ roadRouter?: RoadRouter } = {}) {
  const now = () => options.clock?.() ?? new Date();

  /** The live link behind a token, or the reason it cannot be used. */
  async function resolve(kind: DeliveryLinkKind, token: string) {
    if (!DELIVERY_LINKS.tokenPattern.test(token)) throw INVALID();
    const link = await prisma.deliveryLink.findUnique({
      where: { tokenHash: hashToken(kind, token) },
      include: { member: { include: { user: { select: { name: true } }, mess: { select: { name: true, status: true } }, deliveryAddress: true } } },
    });
    if (!link || link.kind !== kind || link.revokedAt) throw INVALID();
    if (link.expiresAt.getTime() <= now().getTime()) throw EXPIRED();
    // A student who left the mess, or a suspended mess, ends the link's use at once.
    if (link.member.deactivatedAt !== null || link.member.wrongNumberAt !== null || link.member.mess.status === "SUSPENDED") throw INVALID();
    return link;
  }

  async function issue(tenant: TenantContext, kind: DeliveryLinkKind, memberId: string, stopId: string | null, ttlHours: number, actor: Actor): Promise<IssuedLinkResponse> {
    const at = now();
    const token = newToken();
    const expiresAt = new Date(at.getTime() + ttlHours * HOUR);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.deliveryLink.updateMany({ where: { messId: tenant.messId, kind, revokedAt: null, ...(stopId ? { stopId } : { memberId }) }, data: { revokedAt: at } });
        await tx.deliveryLink.create({ data: { messId: tenant.messId, memberId, kind, stopId, tokenHash: hashToken(kind, token), expiresAt, createdBy: actor.userId } });
        await recordAudit(tx, { action: "delivery_link.issued", actorUserId: actor.userId, messId: tenant.messId, targetType: stopId ? "delivery_stop" : "delivery_address", targetId: stopId ?? memberId, metadata: { kind }, ipAddress: actor.ipAddress });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw AppError.conflict("LINK_BUSY", "Another link was issued at the same moment. Try again");
      throw e;
    }
    return { token, path: kind === "TRACK" ? `/track/${token}` : `/delivery-address/${token}`, expiresAt: expiresAt.toISOString() };
  }

  async function revoke(tenant: TenantContext, kind: DeliveryLinkKind, where: { stopId: string } | { memberId: string }, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const r = await tx.deliveryLink.updateMany({ where: { messId: tenant.messId, kind, revokedAt: null, ...where }, data: { revokedAt: now() } });
      if (r.count > 0) await recordAudit(tx, { action: "delivery_link.revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "stopId" in where ? "delivery_stop" : "delivery_address", targetId: "stopId" in where ? where.stopId : where.memberId, metadata: { kind }, ipAddress: actor.ipAddress });
    });
  }

  /** The tracking view of ONE stop of ONE student. The caller has already proved who the student is (a link or a session). */
  async function trackStop(ctx: { messId: string; memberId: string; stopId: string; messName: string; studentName: string }): Promise<Omit<PublicTrackingView, "expiresAt"> & { route: StudentRoute | null }> {
    const at = now();
    const stop = await prisma.deliveryStop.findUnique({ where: { id: ctx.stopId }, include: { trip: true } });
    if (!stop || stop.messId !== ctx.messId || stop.memberId !== ctx.memberId) throw INVALID();
    const { trip } = stop;

    let status: DeliveryPublicStatus;
    if (stop.status === "CANCELLED" || trip.status === "CANCELLED") status = "CANCELLED";
    else if (stop.status === "CONFIRMED") status = "CONFIRMED";
    else if (stop.status === "DELIVERED") status = "DELIVERED";
    else if (trip.status === "PLANNED") status = "NOT_STARTED";
    else if (trip.status === "ACTIVE") status = "ON_THE_WAY";
    else status = "ENDED_WITHOUT_DELIVERY";

    const destination = stop.destLat !== null && stop.destLng !== null ? { latitude: Number(stop.destLat), longitude: Number(stop.destLng) } : null;
    let stopsAhead: number | null = null;
    let partnerLocation: PublicTrackingView["partnerLocation"] = null;
    let eta: PublicTrackingView["eta"] = null;
    let route: StudentRoute | null = null;
    let etaUnavailableReason: PublicTrackingView["etaUnavailableReason"] = status === "ON_THE_WAY" ? null : "NOT_ON_THE_WAY";

    if (status === "ON_THE_WAY") {
      stopsAhead = await prisma.deliveryStop.count({ where: { tripId: trip.id, messId: trip.messId, status: "ASSIGNED", sequence: { lt: stop.sequence } } });
      const last = trip.lastLatitude !== null && trip.lastLongitude !== null && trip.lastLocationAt !== null ? { latitude: Number(trip.lastLatitude), longitude: Number(trip.lastLongitude), at: trip.lastLocationAt } : null;
      const ageSeconds = last ? Math.max(0, Math.round((at.getTime() - last.at.getTime()) / 1000)) : null;
      // A position older than the freshness window is not shown as live, and never feeds an ETA.
      if (last && ageSeconds !== null && ageSeconds <= DELIVERY.freshLocationSeconds) partnerLocation = { latitude: last.latitude, longitude: last.longitude, ageSeconds };
      const recent = await prisma.deliveryLocationPoint.findMany({
        where: { tripId: trip.id, messId: trip.messId, recordedAt: { gte: new Date(at.getTime() - DELIVERY.etaSpeedWindowSeconds * 1000) } },
        select: { speedMps: true, recordedAt: true },
        orderBy: { recordedAt: "desc" },
        take: 20,
      });
      const input = { last, destination, recent, isNextStop: stopsAhead === 0, now: at };
      let r = estimateEta(input);
      // The routing server is asked only when this student is next, the position is fresh and there is a destination:
      // one question, from the partner to THIS student's own address (never through anyone else's stop).
      const askable = last !== null && destination !== null && stopsAhead === 0 && ageSeconds !== null && ageSeconds <= DELIVERY.freshLocationSeconds;
      if (askable && options.roadRouter) {
        const road = await options.roadRouter([last, destination]).catch(() => null);
        if (road) {
          r = estimateEta({ ...input, road: { distanceM: road.distanceM, durationS: road.durationS } });
          route = { coordinates: road.coordinates, distanceM: Math.round(road.distanceM) };
        }
      } else if (r.minutes !== null && options.roadDistance && last && destination) {
        const road = await options.roadDistance(last, destination).catch(() => null);
        if (road !== null) r = estimateEta({ ...input, roadDistanceMeters: road });
      }
      if (r.minutes !== null) eta = { minutes: r.minutes, approximate: true, method: r.method };
      etaUnavailableReason = r.minutes === null ? r.reason : null;
    }

    return {
      messName: ctx.messName,
      studentFirstName: firstName(ctx.studentName),
      serviceDate: stop.trip.serviceDate.toISOString().slice(0, 10),
      status,
      stopsAhead,
      partnerLocation,
      destination: status === "ON_THE_WAY" || status === "NOT_STARTED" ? destination : null,
      eta,
      etaUnavailableReason,
      route,
      canConfirm: status === "DELIVERED",
      confirmedAt: stop.confirmedAt?.toISOString() ?? null,
    };
  }

  async function confirmStop(messId: string, memberId: string, stopId: string): Promise<ConfirmReceiptResponse> {
      const at = now();
    return prisma.$transaction(async (tx) => {
      const r = await tx.deliveryStop.updateMany({
        where: { id: stopId, messId: messId, memberId: memberId, status: "DELIVERED" },
        data: { status: "CONFIRMED", confirmedAt: at, confirmedBy: "STUDENT" },
      });
      const stop = await tx.deliveryStop.findFirst({ where: { id: stopId, messId: messId, memberId: memberId } });
      if (!stop) throw INVALID();
      if (r.count === 0) {
        if (stop.status === "CONFIRMED" && stop.confirmedAt) return { confirmed: true as const, alreadyConfirmed: true, confirmedAt: stop.confirmedAt.toISOString() };
        if (stop.status === "ASSIGNED") throw STATE("Your delivery has not been marked as delivered yet");
        throw STATE("This delivery was cancelled");
      }
      await recordAudit(tx, { action: "delivery_stop.confirmed", actorUserId: null, messId: messId, targetType: "delivery_stop", targetId: stopId, metadata: { by: "STUDENT" } });
      // Every stop confirmed: the run is over (no-op if the trip already ended some other way).
      const open = await tx.deliveryStop.count({ where: { messId: messId, tripId: stop.tripId, status: { in: ["ASSIGNED", "DELIVERED"] } } });
      if (open === 0) await tx.deliveryTrip.updateMany({ where: { id: stop.tripId, messId: messId, status: "ACTIVE" }, data: { status: "COMPLETED", endedAt: at, completionReason: "ALL_CONFIRMED" } });
      return { confirmed: true as const, alreadyConfirmed: false, confirmedAt: at.toISOString() };
    });
  }

  return {
    // ── Messwala side ───────────────────────────────────────────────────────────────────────────────────────────
    async issueTrackingLink(tenant: TenantContext, tripId: string, stopId: string, actor: Actor): Promise<IssuedLinkResponse> {
      const stop = await prisma.deliveryStop.findFirst({ where: { id: stopId, tripId, messId: tenant.messId }, include: { trip: { select: { status: true } } } });
      if (!stop) throw AppError.notFound("Stop not found");
      if (stop.status === "CANCELLED" || stop.trip.status === "CANCELLED") throw STATE("This delivery was cancelled");
      return issue(tenant, "TRACK", stop.memberId, stop.id, DELIVERY_LINKS.trackTtlHours, actor);
    },
    async revokeTrackingLink(tenant: TenantContext, tripId: string, stopId: string, actor: Actor): Promise<void> {
      const stop = await prisma.deliveryStop.findFirst({ where: { id: stopId, tripId, messId: tenant.messId }, select: { id: true } });
      if (!stop) throw AppError.notFound("Stop not found");
      await revoke(tenant, "TRACK", { stopId }, actor);
    },
    async issueAddressLink(tenant: TenantContext, studentId: string, actor: Actor): Promise<IssuedLinkResponse> {
      const m = await prisma.messMember.findFirst({ where: { id: studentId, messId: tenant.messId, role: "STUDENT", deactivatedAt: null, wrongNumberAt: null }, select: { id: true } });
      if (!m) throw AppError.notFound("Student not found");
      return issue(tenant, "ADDRESS", studentId, null, DELIVERY_LINKS.addressTtlHours, actor);
    },
    async revokeAddressLink(tenant: TenantContext, studentId: string, actor: Actor): Promise<void> {
      const m = await prisma.messMember.findFirst({ where: { id: studentId, messId: tenant.messId, role: "STUDENT" }, select: { id: true } });
      if (!m) throw AppError.notFound("Student not found");
      await revoke(tenant, "ADDRESS", { memberId: studentId }, actor);
    },

    // ── Student side: signed-in student (the app) ───────────────────────────────────────────────────────────────
    /**
     * The signed-in student's own current delivery: the newest stop that is not cancelled, planned for yesterday or later.
     * The student is the membership the caller proved; nothing in the request names a stop.
     */
    async trackForMember(messId: string, memberId: string): Promise<StudentDeliveryResponse> {
      const since = new Date(now().getTime() - 24 * HOUR);
      const stop = await prisma.deliveryStop.findFirst({
        where: { messId, memberId, status: { not: "CANCELLED" }, trip: { status: { not: "CANCELLED" }, serviceDate: { gte: new Date(since.toISOString().slice(0, 10)) } } },
        orderBy: [{ trip: { serviceDate: "desc" } }, { createdAt: "desc" }],
        select: { id: true, member: { select: { displayName: true, user: { select: { name: true } }, mess: { select: { name: true } } } } },
      });
      if (!stop) return { delivery: null };
      const view = await trackStop({ messId, memberId, stopId: stop.id, messName: stop.member.mess.name, studentName: stop.member.displayName ?? stop.member.user.name });
      return { delivery: { stopId: stop.id, ...view } };
    },

    async confirmForMember(messId: string, memberId: string, stopId: string): Promise<ConfirmReceiptResponse> {
      return confirmStop(messId, memberId, stopId);
    },

    // ── Student side: tracking ──────────────────────────────────────────────────────────────────────────────────
    async track(token: string): Promise<PublicTrackingView> {
      const link = await resolve("TRACK", token);
      const view = await trackStop({ messId: link.messId, memberId: link.memberId, stopId: link.stopId!, messName: link.member.mess.name, studentName: link.member.displayName ?? link.member.user.name });
      return { ...view, expiresAt: link.expiresAt.toISOString() };
    },

    /** "Yes, received". Only the student's own stop, only after the partner marked it delivered, and only once. */
    async confirmReceipt(token: string): Promise<ConfirmReceiptResponse> {
      const link = await resolve("TRACK", token);
      return confirmStop(link.messId, link.memberId, link.stopId!);
    },

    // ── Student side: address (separate link, separate routes) ─────────────────────────────────────────────────
    async getAddress(token: string): Promise<PublicAddressView> {
      const link = await resolve("ADDRESS", token);
      const a = link.member.deliveryAddress;
      return {
        messName: link.member.mess.name,
        studentFirstName: firstName(link.member.displayName ?? link.member.user.name),
        saved: a !== null,
        address: a
          ? { preference: a.preference, line1: a.line1, area: a.area, landmark: a.landmark, city: a.city, pinCode: a.pinCode, latitude: num(a.latitude), longitude: num(a.longitude), instructions: a.instructions }
          : { preference: "MESS_PICKUP", line1: null, area: null, landmark: null, city: null, pinCode: null, latitude: null, longitude: null, instructions: null },
        expiresAt: link.expiresAt.toISOString(),
      };
    },

    /** Saves the student's own address. Deliveries already planned keep the address they were planned with. */
    async updateAddress(token: string, input: DeliveryAddressInput): Promise<PublicAddressView> {
      const link = await resolve("ADDRESS", token);
      const data = { preference: input.preference, line1: input.line1, area: input.area, landmark: input.landmark, city: input.city, pinCode: input.pinCode, latitude: input.latitude, longitude: input.longitude, instructions: input.instructions, updatedBy: null };
      await prisma.$transaction(async (tx) => {
        await tx.studentDeliveryAddress.upsert({ where: { messId_memberId: { messId: link.messId, memberId: link.memberId } }, create: { messId: link.messId, memberId: link.memberId, ...data }, update: data });
        await recordAudit(tx, { action: "delivery_address.updated", actorUserId: null, messId: link.messId, targetType: "delivery_address", targetId: link.memberId, metadata: { preference: input.preference, by: "STUDENT" } });
      });
      return this.getAddress(token);
    },
  };
}
export type DeliveryLinksService = ReturnType<typeof createDeliveryLinksService>;
