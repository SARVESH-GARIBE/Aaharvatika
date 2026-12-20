import type {
  AnnouncementListResponse,
  AnnouncementPreviewResponse,
  AnnouncementView,
  MealTypeListResponse,
  PreviewAnnouncementRequest,
  SendAnnouncementRequest,
  ShortageReportListResponse,
  ShortageReportView,
  UpdateShortageReportRequest,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listShortageReports = (messId: string, signal?: AbortSignal) => api<ShortageReportListResponse>(`${m(messId)}/shortage-reports`, sig(signal));
export const updateShortageReport = (messId: string, id: string, body: UpdateShortageReportRequest) =>
  api<ShortageReportView>(`${m(messId)}/shortage-reports/${encodeURIComponent(id)}`, { method: "PATCH", body });

export const listAnnouncements = (messId: string, signal?: AbortSignal) => api<AnnouncementListResponse>(`${m(messId)}/announcements`, sig(signal));
export const previewAnnouncement = (messId: string, body: PreviewAnnouncementRequest) => api<AnnouncementPreviewResponse>(`${m(messId)}/announcements/preview`, { method: "POST", body });
export const sendAnnouncement = (messId: string, body: SendAnnouncementRequest) => api<AnnouncementView>(`${m(messId)}/announcements`, { method: "POST", body });
export const listNotificationMeals = (messId: string, signal?: AbortSignal) => api<MealTypeListResponse>(`${m(messId)}/meal-types`, sig(signal));
