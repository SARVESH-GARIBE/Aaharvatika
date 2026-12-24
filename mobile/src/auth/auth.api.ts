import type { CurrentUserResponse, LoginRequest } from "@aaharvatika/shared";
import { api, ApiError } from "../api/client";

/** The signed-in user, or null when there is no valid session (not an error). */
export async function fetchMe(): Promise<CurrentUserResponse | null> {
  try {
    return await api<CurrentUserResponse>("/auth/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export const login = (body: LoginRequest) => api<CurrentUserResponse>("/auth/login", { method: "POST", body });
export const logout = () => api<void>("/auth/logout", { method: "POST", body: {} });
