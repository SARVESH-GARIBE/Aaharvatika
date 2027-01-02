import type { MemberResponse, StaffInvitationListResponse, StaffRole } from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const one = (messId: string, id: string) => `${base(messId)}/members/${encodeURIComponent(id)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listMembers = (messId: string, signal?: AbortSignal) => api<MemberResponse[]>(`${base(messId)}/members`, { query: { includeInactive: "true" }, ...sig(signal) });
export const addStaff = (messId: string, email: string, role: StaffRole) => api<MemberResponse>(`${base(messId)}/members`, { method: "POST", body: { email, role } });
export const changeRole = (messId: string, id: string, role: StaffRole) => api<MemberResponse>(one(messId, id), { method: "PATCH", body: { role } });
export const deactivate = (messId: string, id: string) => api<MemberResponse>(`${one(messId, id)}/deactivate`, { method: "POST", body: {} });
export const reactivate = (messId: string, id: string, role: StaffRole) => api<MemberResponse>(`${one(messId, id)}/reactivate`, { method: "POST", body: { role } });

export const listInvitations = (messId: string, signal?: AbortSignal) => api<StaffInvitationListResponse>(`${base(messId)}/staff-invitations`, sig(signal));
export const revokeInvitation = (messId: string, id: string) => api<void>(`${base(messId)}/staff-invitations/${encodeURIComponent(id)}/revoke`, { method: "POST", body: {} });
