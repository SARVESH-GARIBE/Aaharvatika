import type {
  CreateMessRequest,
  ImportStudentsRequest,
  ImportStudentsResponse,
  MemberResponse,
  MenuSettingsResponse,
  MessResponse,
  MessTimeZoneResponse,
  ServiceWindowHistoryResponse,
  ServiceWindowRequest,
  StaffRole,
  StudentDetailResponse,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/** Mess onboarding and setup: the mess itself, its meal types and times, staff, and bulk students. */

const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const e = encodeURIComponent;

export const createMess = (body: CreateMessRequest) => api<MessResponse>("/messes", { method: "POST", body });
export const getMess = (messId: string, signal?: AbortSignal) => api<MessResponse>(m(messId), sig(signal));
export const setCity = (messId: string, city: string) => api<MessResponse>(`${m(messId)}/city`, { method: "PUT", body: { city } });
export const setTimeZone = (messId: string, timeZone: string) => api<MessTimeZoneResponse>(`${m(messId)}/time-zone`, { method: "PUT", body: { timeZone } });

// Meal types and service windows (menus:manage; work while the mess is PENDING).
export const createMealType = (messId: string, name: string) => api<unknown>(`${m(messId)}/meal-types`, { method: "POST", body: { name } });
export const renameMealType = (messId: string, id: string, name: string) => api<unknown>(`${m(messId)}/meal-types/${e(id)}`, { method: "PATCH", body: { name } });
/** Every active meal type, in the new order (menus, the kitchen and Today list meals in this order). */
export const reorderMealTypes = (messId: string, ids: string[]) => api<unknown>(`${m(messId)}/meal-types/order`, { method: "PUT", body: { ids } });
export const setMealTypeArchived = (messId: string, id: string, archived: boolean) =>
  api<unknown>(`${m(messId)}/meal-types/${e(id)}/${archived ? "archive" : "restore"}`, { method: "POST", body: {} });
export const setServiceWindow = (messId: string, id: string, body: ServiceWindowRequest) =>
  api<unknown>(`${m(messId)}/meal-types/${e(id)}/service-window`, { method: "PUT", body });
export const getServiceWindows = (messId: string, id: string, signal?: AbortSignal) =>
  api<ServiceWindowHistoryResponse>(`${m(messId)}/meal-types/${e(id)}/service-windows`, sig(signal));
export const getMenuSettings = (messId: string, signal?: AbortSignal) => api<MenuSettingsResponse>(`${m(messId)}/menu-settings`, sig(signal));
export const setMenuSettings = (messId: string, defaultTemplateId: string | null) =>
  api<MenuSettingsResponse>(`${m(messId)}/menu-settings`, { method: "PUT", body: { defaultTemplateId } });

// Staff (members:manage). The member list also holds students; the staff screen shows staff only.
export const listMembers = (messId: string, includeInactive: boolean, signal?: AbortSignal) =>
  api<MemberResponse[]>(`${m(messId)}/members`, { query: { includeInactive: String(includeInactive) }, ...sig(signal) });
export const addStaff = (messId: string, email: string, role: StaffRole) => api<MemberResponse>(`${m(messId)}/members`, { method: "POST", body: { email, role } });
export const changeStaffRole = (messId: string, memberId: string, role: StaffRole) => api<MemberResponse>(`${m(messId)}/members/${e(memberId)}`, { method: "PATCH", body: { role } });
export const deactivateStaff = (messId: string, memberId: string) => api<MemberResponse>(`${m(messId)}/members/${e(memberId)}/deactivate`, { method: "POST", body: {} });
export const reactivateStaff = (messId: string, memberId: string, role: StaffRole) =>
  api<MemberResponse>(`${m(messId)}/members/${e(memberId)}/reactivate`, { method: "POST", body: { role } });

// Students (students:manage; ACTIVE mess).
export const renameStudent = (messId: string, studentId: string, name: string) =>
  api<StudentDetailResponse>(`${m(messId)}/students/${e(studentId)}/name`, { method: "POST", body: { name } });
export const importStudents = (messId: string, body: ImportStudentsRequest) => api<ImportStudentsResponse>(`${m(messId)}/students/import`, { method: "POST", body });
