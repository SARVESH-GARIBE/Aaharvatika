import type { CopyFromVersionRequest, MenuCalendarResponse, MenuDayResponse, SetOverrideRequest } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const days = (messId: string) => `/messes/${encodeURIComponent(messId)}/menu-days`;
const day = (messId: string, date: string) => `${days(messId)}/${encodeURIComponent(date)}`;
const override = (messId: string, date: string, mealTypeId: string) => `${day(messId, date)}/overrides/${encodeURIComponent(mealTypeId)}`;
const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

export const getCalendar = (messId: string, from: string, to: string, signal?: AbortSignal) =>
  api<MenuCalendarResponse>(days(messId), { query: { from, to }, ...withSignal(signal) });

export const getDay = (messId: string, date: string, signal?: AbortSignal) => api<MenuDayResponse>(day(messId, date), withSignal(signal));

export const setOverride = (messId: string, date: string, mealTypeId: string, body: SetOverrideRequest) =>
  api<MenuDayResponse>(override(messId, date, mealTypeId), { method: "PUT", body });

export const clearOverride = (messId: string, date: string, mealTypeId: string) =>
  api<MenuDayResponse>(override(messId, date, mealTypeId), { method: "DELETE" });

export const copyFromVersion = (messId: string, date: string, body: CopyFromVersionRequest) =>
  api<MenuDayResponse>(`${day(messId, date)}/overrides/from-version`, { method: "POST", body });
