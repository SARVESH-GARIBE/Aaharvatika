import type { IssueManualPassRequest, ManualPassOptionsResponse, ManualPassResponse, MealCollectionListResponse, VoidCollectionRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
export const listCollections = (messId: string, date: string, signal?: AbortSignal) => api<MealCollectionListResponse>(`${mess(messId)}/meal-collections`, { query: { date }, ...(signal ? { signal } : {}) });
export const voidCollection = (messId: string, id: string, body: VoidCollectionRequest) => api<unknown>(`${mess(messId)}/meal-collections/${encodeURIComponent(id)}/void`, { method: "POST", body });
export const passOptions = (messId: string, studentId: string, signal?: AbortSignal) => api<ManualPassOptionsResponse>(`${mess(messId)}/students/${encodeURIComponent(studentId)}/meal-passes/open`, signal ? { signal } : {});
export const issuePass = (messId: string, studentId: string, body: IssueManualPassRequest) => api<ManualPassResponse>(`${mess(messId)}/students/${encodeURIComponent(studentId)}/meal-passes`, { method: "POST", body });
