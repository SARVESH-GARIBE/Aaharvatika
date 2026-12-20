import type { JoinApprovedResponse, JoinLinkResponse, JoinRequestListResponse, JoinRequestSubmittedResponse, PublicJoinInfoResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const publicPath = (token: string) => `/public/join/${encodeURIComponent(token)}`;

export const getJoinLink = (messId: string, signal?: AbortSignal) => api<JoinLinkResponse>(`${base(messId)}/join-link`, signal ? { signal } : {});
/** Turns joining on, or replaces the link (the old link and QR code stop working). */
export const rotateJoinLink = (messId: string) => api<JoinLinkResponse>(`${base(messId)}/join-link`, { method: "POST", body: {} });
export const disableJoinLink = (messId: string) => api<JoinLinkResponse>(`${base(messId)}/join-link`, { method: "DELETE" });

export const listJoinRequests = (messId: string, signal?: AbortSignal) => api<JoinRequestListResponse>(`${base(messId)}/join-requests`, signal ? { signal } : {});
export const approveJoinRequest = (messId: string, id: string) => api<JoinApprovedResponse>(`${base(messId)}/join-requests/${encodeURIComponent(id)}/approve`, { method: "POST", body: {} });
export const rejectJoinRequest = (messId: string, id: string) => api<void>(`${base(messId)}/join-requests/${encodeURIComponent(id)}/reject`, { method: "POST", body: {} });

/** The public join page: no session needed. */
export const getJoinInfo = (token: string, signal?: AbortSignal) => api<PublicJoinInfoResponse>(publicPath(token), signal ? { signal } : {});
export const submitJoinRequest = (token: string, body: { name: string; phone: string }) => api<JoinRequestSubmittedResponse>(publicPath(token), { method: "POST", body });

/** The address the QR code holds: this site's own origin, so it works on any deployment. */
export const joinUrl = (token: string) => `${window.location.origin}/join/${token}`;
