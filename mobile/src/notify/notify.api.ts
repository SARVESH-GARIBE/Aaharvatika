import type { AnnouncementListResponse, AnnouncementPreviewResponse, AnnouncementView, MealTypeListResponse, PreviewAnnouncementRequest, SendAnnouncementRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listAnnouncements = (messId: string, signal?: AbortSignal) => api<AnnouncementListResponse>(`${m(messId)}/announcements`, sig(signal));
export const previewAnnouncement = (messId: string, body: PreviewAnnouncementRequest) => api<AnnouncementPreviewResponse>(`${m(messId)}/announcements/preview`, { method: "POST", body });
export const sendAnnouncement = (messId: string, body: SendAnnouncementRequest) => api<AnnouncementView>(`${m(messId)}/announcements`, { method: "POST", body });
export const listMealTypes = (messId: string, signal?: AbortSignal) => api<MealTypeListResponse>(`${m(messId)}/meal-types`, sig(signal));
