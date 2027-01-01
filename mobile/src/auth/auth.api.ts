import type { CurrentUserResponse, LoginRequest, StudentMembershipView } from "@aaharvatika/shared";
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
export interface StudentMe {
  memberships: StudentMembershipView[];
}
/** The signed-in student's own active memberships; null when there is no student session. */
export async function fetchStudentMe(): Promise<StudentMe | null> {
  try {
    return await api<StudentMe>("/student/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export const logout = () => api<void>("/auth/logout", { method: "POST", body: {} });

/** Whether the server can send password-reset e-mail at all (it says so instead of pretending). */
export const getResetAvailability = () => api<{ available: boolean }>("/auth/password/reset-availability");

/**
 * Asks for a reset link. The answer is the same whether or not the address has an account, so nothing here can be used to
 * find out who is registered. The link in the e-mail opens the website's reset page; the new password is chosen there.
 */
export const requestPasswordReset = (email: string) => api<{ delivered: boolean }>("/auth/password/forgot", { method: "POST", body: { email } });
