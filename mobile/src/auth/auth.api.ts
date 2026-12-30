import type { CurrentUserResponse, GoogleConfigResponse, GoogleLoginRequest, LoginRequest } from "@aaharvatika/shared";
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

/**
 * Signs in, then asks the server who this phone is. The phone's cookie jar must have kept the session cookie for that
 * second request to succeed: if it did not, every later request would fail with a confusing "session ended", so the
 * sign-in itself is reported as failed here, with its own message. The password is sent exactly as typed.
 */
export async function login(body: LoginRequest): Promise<CurrentUserResponse> {
  await api<CurrentUserResponse>("/auth/login", { method: "POST", body });
  try {
    return await api<CurrentUserResponse>("/auth/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      throw new ApiError(401, "SESSION_NOT_KEPT", "Signed in, but this phone did not keep the session", undefined, error.requestId);
    }
    throw error;
  }
}
export const logout = () => api<void>("/auth/logout", { method: "POST", body: {} });

export const getGoogleConfig = () => api<GoogleConfigResponse>("/auth/google/config");
/** Same check as the password sign-in: ask who this phone is afterwards, so a cookie that was not kept is reported as such. */
export async function googleLogin(body: GoogleLoginRequest): Promise<CurrentUserResponse> {
  await api<CurrentUserResponse>("/auth/google", { method: "POST", body });
  try {
    return await api<CurrentUserResponse>("/auth/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new ApiError(401, "SESSION_NOT_KEPT", "Signed in, but this phone did not keep the session", undefined, error.requestId);
    throw error;
  }
}
