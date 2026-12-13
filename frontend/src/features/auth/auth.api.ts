import type { CurrentUserResponse, LoginRequest, RegisterRequest, RegistrationStartedResponse, ResendCodeRequest, VerifyEmailRequest } from "@aaharvatika/shared";
import { api, ApiError } from "../../lib/api-client";

/** The signed-in user, or null if there is no valid session (that is not an error here). */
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

export const startRegistration = (body: RegisterRequest) => api<RegistrationStartedResponse>("/auth/register/start", { method: "POST", body });
export const resendCode = (body: ResendCodeRequest) => api<RegistrationStartedResponse>("/auth/register/resend", { method: "POST", body });
export const verifyEmail = (body: VerifyEmailRequest) => api<CurrentUserResponse>("/auth/register/verify", { method: "POST", body });

export const register = (body: RegisterRequest) => api<CurrentUserResponse>("/auth/register", { method: "POST", body });
