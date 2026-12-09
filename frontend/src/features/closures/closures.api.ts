import type {
  ClosureListResponse,
  CreateClosureRequest,
  CreateClosureResponse,
  CreateWeeklyOffRequest,
  MealClosureView,
  WeeklyOffView,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/** Closures and holidays (messwala only; work while the mess is PENDING). Nothing is ever deleted. */

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const e = encodeURIComponent;

export const listClosures = (messId: string, signal?: AbortSignal) => api<ClosureListResponse>(`${m(messId)}/closures`, signal ? { signal } : {});
export const createClosure = (messId: string, body: CreateClosureRequest) => api<CreateClosureResponse>(`${m(messId)}/closures`, { method: "POST", body });
export const liftClosure = (messId: string, closureId: string, reason: string) =>
  api<MealClosureView>(`${m(messId)}/closures/${e(closureId)}/lift`, { method: "POST", body: { reason } });
export const createWeeklyOff = (messId: string, body: CreateWeeklyOffRequest) =>
  api<{ weeklyOffs: WeeklyOffView[] }>(`${m(messId)}/weekly-offs`, { method: "POST", body });
export const endWeeklyOff = (messId: string, weeklyOffId: string, effectiveUntil: string) =>
  api<WeeklyOffView>(`${m(messId)}/weekly-offs/${e(weeklyOffId)}/end`, { method: "POST", body: { effectiveUntil } });
