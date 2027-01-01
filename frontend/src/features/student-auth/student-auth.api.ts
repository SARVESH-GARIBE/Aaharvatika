import type { StudentSessionResponse } from "@aaharvatika/shared";
import { api, ApiError } from "../../lib/api-client";

/** The signed-in student's own memberships, or null when there is no session (that is not an error here). */
export async function fetchStudentMe(): Promise<StudentSessionResponse | null> {
  try {
    return await api<StudentSessionResponse>("/student/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}
