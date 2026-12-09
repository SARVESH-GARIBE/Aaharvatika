import type { IssueManualPassRequest, ManualPassOptionsResponse, ManualPassResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const passes = (messId: string, studentId: string) => `/messes/${encodeURIComponent(messId)}/students/${encodeURIComponent(studentId)}/meal-passes`;

/** The meals whose collection window is open now for this student, with any pass that still works. */
export const getManualPassOptions = (messId: string, studentId: string, signal?: AbortSignal) =>
  api<ManualPassOptionsResponse>(`${passes(messId, studentId)}/open`, signal ? { signal } : {});

/** Issues the pass. The token comes back ONLY in this response body: never in a URL, never cached by the query layer. */
export const issueManualPass = (messId: string, studentId: string, body: IssueManualPassRequest) =>
  api<ManualPassResponse>(passes(messId, studentId), { method: "POST", body });
