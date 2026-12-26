import type { AuthConfigResponse, CurrentUserResponse, LoginRequest, RegisterRequest, VerifyEmailRequest, CreateMessRequest, StudentLoginRequest, StudentMembershipView } from "@aaharvatika/shared";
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

/** Phone + the 6-digit code the student got on WhatsApp. As with the owner sign-in, the session is checked straight away. */
export async function studentLogin(body: StudentLoginRequest): Promise<StudentMe> {
  await api<StudentMe>("/auth/student/login", { method: "POST", body });
  try {
    return await api<StudentMe>("/student/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new ApiError(401, "SESSION_NOT_KEPT", "Signed in, but this phone did not keep the session", undefined, error.requestId);
    throw error;
  }
}

export const logout = () => api<void>("/auth/logout", { method: "POST", body: {} });

// ── Owner sign-up: an account first, then the mess. A separate flow from sign-in. ──

/** How sign-up works on this server: with an emailed code, or directly (no email provider). Unknown means "code". */
export async function signUpNeedsCode(): Promise<boolean> {
  try {
    return (await api<AuthConfigResponse>("/auth/config")).emailVerificationRequired;
  } catch {
    return true; // an older server: the code flow, as the website does
  }
}
/** Creates the account and signs in (the session cookie is kept like at sign-in). */
export const registerAccount = (body: RegisterRequest) => api<CurrentUserResponse>("/auth/register", { method: "POST", body });
export const startRegistration = (body: RegisterRequest) => api<{ email: string }>("/auth/register/start", { method: "POST", body });
export const verifyRegistration = (body: VerifyEmailRequest) => api<CurrentUserResponse>("/auth/register/verify", { method: "POST", body });
/** Creates the mess; the signed-in user becomes its MESSWALA. No approval step. */
export const createMess = (body: CreateMessRequest) => api<{ id: string }>("/messes", { method: "POST", body });
