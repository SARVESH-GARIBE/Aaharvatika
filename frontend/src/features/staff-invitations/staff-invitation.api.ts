import type { AcceptStaffInvitationResponse, CreateStaffInvitationRequest, CreateStaffInvitationResponse, PublicStaffInvitationResponse, StaffInvitationListResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/staff-invitations`;

export const listStaffInvitations = (messId: string, signal?: AbortSignal) => api<StaffInvitationListResponse>(base(messId), signal ? { signal } : {});
export const createStaffInvitation = (messId: string, body: Omit<CreateStaffInvitationRequest, "role"> & { role?: CreateStaffInvitationRequest["role"] }) => api<CreateStaffInvitationResponse>(base(messId), { method: "POST", body });
export const revokeStaffInvitation = (messId: string, id: string) => api<void>(`${base(messId)}/${encodeURIComponent(id)}/revoke`, { method: "POST", body: {} });

/** The invited person's side. Reading needs no account; accepting needs a signed-in one. */
export const getStaffInvitation = (token: string, signal?: AbortSignal) => api<PublicStaffInvitationResponse>(`/public/staff-invitations/${encodeURIComponent(token)}`, signal ? { signal } : {});
export const acceptStaffInvitation = (token: string) => api<AcceptStaffInvitationResponse>(`/staff-invitations/${encodeURIComponent(token)}/accept`, { method: "POST", body: {} });

/** The address the messwala shares: this site's own origin, so it works on any deployment. */
export const staffInvitationUrl = (token: string) => `${window.location.origin}/join-staff/${token}`;
