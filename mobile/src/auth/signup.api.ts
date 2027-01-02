import type {
  AuthConfigResponse,
  CreateMessRequest,
  CurrentUserResponse,
  MessResponse,
  PasswordResetAvailabilityResponse,
  PasswordResetRequestedResponse,
  RegisterRequest,
  RegistrationStartedResponse,
  VerifyEmailRequest,
} from "@aaharvatika/shared";
import { api } from "../api/client";

export const getAuthConfig = () => api<AuthConfigResponse>("/auth/config");
export const register = (body: RegisterRequest) => api<CurrentUserResponse>("/auth/register", { method: "POST", body });
export const startRegistration = (body: RegisterRequest) => api<RegistrationStartedResponse>("/auth/register/start", { method: "POST", body });
export const resendCode = (email: string) => api<RegistrationStartedResponse>("/auth/register/resend", { method: "POST", body: { email } });
export const verifyEmail = (body: VerifyEmailRequest) => api<CurrentUserResponse>("/auth/register/verify", { method: "POST", body });
export const getResetAvailability = () => api<PasswordResetAvailabilityResponse>("/auth/password/reset-availability");
export const requestPasswordReset = (email: string) => api<PasswordResetRequestedResponse>("/auth/password/forgot", { method: "POST", body: { email } });
export const createMess = (body: CreateMessRequest) => api<MessResponse>("/messes", { method: "POST", body });
