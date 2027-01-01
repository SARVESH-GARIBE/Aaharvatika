import type { OpenStudentLinkResponse, StudentLoginRequest, StudentSessionResponse } from "@aaharvatika/shared";
import { api, ApiError } from "../../lib/api-client";

export const studentLogin = (body: StudentLoginRequest) => api<StudentSessionResponse>("/auth/student/login", { method: "POST", body });

/** Signs in with the private link of an arrival message. */
export const openStudentLink = (token: string) => api<OpenStudentLinkResponse>("/auth/student/link", { method: "POST", body: { token } });

/** The signed-in student's own memberships, or null when there is no session (that is not an error here). */
export async function fetchStudentMe(): Promise<StudentSessionResponse | null> {
  try {
    return await api<StudentSessionResponse>("/student/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}
