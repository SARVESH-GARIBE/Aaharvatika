import type { GoogleConfigResponse, GoogleLinkRequest, GoogleLinkResponse, GoogleLoginRequest, ForgotPasswordRequest, PasswordResetAvailabilityResponse, PasswordResetRequestedResponse, ResetPasswordRequest, AuthConfigResponse, ChangePasswordRequest, DemoAccountResponse, ProfileResponse, UpdateProfileRequest, CurrentUserResponse, LoginRequest, RegisterRequest, RegistrationStartedResponse, ResendCodeRequest, VerifyEmailRequest } from "@aaharvatika/shared";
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

/** How sign-up works on this server. A failure is reported to the caller, which then falls back to the code flow. */
export const getAuthConfig = () => api<AuthConfigResponse>("/auth/config");
export const register = (body: RegisterRequest) => api<CurrentUserResponse>("/auth/register", { method: "POST", body });

export const getDemoAccount = () => api<DemoAccountResponse>("/auth/demo");
export const getProfile = () => api<ProfileResponse>("/auth/profile");
export const updateProfile = (body: UpdateProfileRequest) => api<ProfileResponse>("/auth/profile", { method: "PATCH", body });
export const changePassword = (body: ChangePasswordRequest) => api<void>("/auth/password", { method: "POST", body });

export const getResetAvailability = () => api<PasswordResetAvailabilityResponse>("/auth/password/reset-availability");
export const requestPasswordReset = (body: ForgotPasswordRequest) => api<PasswordResetRequestedResponse>("/auth/password/forgot", { method: "POST", body });
export const resetPassword = (body: ResetPasswordRequest) => api<void>("/auth/password/reset", { method: "POST", body });

export const getGoogleConfig = () => api<GoogleConfigResponse>("/auth/google/config");
export const googleLogin = (body: GoogleLoginRequest) => api<CurrentUserResponse>("/auth/google", { method: "POST", body });
export const linkGoogle = (body: GoogleLinkRequest) => api<GoogleLinkResponse>("/auth/google/link", { method: "POST", body });
