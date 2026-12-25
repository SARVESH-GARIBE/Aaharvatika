import type { ChangePasswordRequest, MessResponse, ProfileResponse, SetMessCityRequest, UpdateProfileRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

/** The signed-in user's own details (the name is the only editable field, on the website). */
export const getProfile = (signal?: AbortSignal) => api<ProfileResponse>("/auth/profile", sig(signal));
/** The mess's own details; the mess comes from the owner's membership and is checked again by the server. */
export const getMess = (messId: string, signal?: AbortSignal) => api<MessResponse>(`/messes/${encodeURIComponent(messId)}`, sig(signal));

export const updateProfile = (body: UpdateProfileRequest) => api<ProfileResponse>("/auth/profile", { method: "PATCH", body });
export const changePassword = (body: ChangePasswordRequest) => api<void>("/auth/password", { method: "POST", body });
export const setCity = (messId: string, body: SetMessCityRequest) => api<MessResponse>(`/messes/${encodeURIComponent(messId)}/city`, { method: "PUT", body });
