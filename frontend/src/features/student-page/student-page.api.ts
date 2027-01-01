import { studentPagePath, type ConfirmReceiptResponse, type CustomizeMealRequest, type CustomizeMealResponse, type MealFeedbackRequest, type MealFeedbackResponse, type PublicStudentPageInfo, type StudentBillResponse, type StudentDeliveryResponse, type StudentMealsResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const mine = (messId: string) => `/student/messes/${encodeURIComponent(messId)}`;
const opt = (signal?: AbortSignal) => (signal ? { signal } : {});

export const getStudentMeals = (messId: string, signal?: AbortSignal) => api<StudentMealsResponse>(`${mine(messId)}/meals`, opt(signal));
export const customizeMeal = (messId: string, body: CustomizeMealRequest) => api<CustomizeMealResponse>(`${mine(messId)}/meals/customize`, { method: "POST", body });
export const cancelMealChange = (messId: string, id: string) => api<void>(`${mine(messId)}/meals/changes/${encodeURIComponent(id)}`, { method: "DELETE" });
export const sendMealFeedback = (messId: string, body: MealFeedbackRequest) => api<void>(`${mine(messId)}/meals/feedback`, { method: "PUT", body });
export const getStudentDelivery = (messId: string, signal?: AbortSignal) => api<StudentDeliveryResponse>(`${mine(messId)}/delivery`, opt(signal));
export const confirmTiffin = (messId: string, stopId: string) => api<ConfirmReceiptResponse>(`${mine(messId)}/delivery/${encodeURIComponent(stopId)}/received`, { method: "POST", body: {} });
export const getStudentBill = (messId: string, signal?: AbortSignal) => api<StudentBillResponse>(`${mine(messId)}/bill`, opt(signal));

/** Before signing in: the mess's name and where to send LOGIN. */
export const getStudentPageInfo = (messId: string, signal?: AbortSignal) => api<PublicStudentPageInfo>(`/public/student-page/${encodeURIComponent(messId)}`, opt(signal));

/** The messwala's side. */
export const getMealFeedback = (messId: string, days: number, signal?: AbortSignal) => api<MealFeedbackResponse>(`/messes/${encodeURIComponent(messId)}/meal-feedback`, { query: { days }, ...opt(signal) });
/** The address in the wall QR code: this site's own origin, so it works on any deployment. */
export const studentPageUrl = (messId: string) => `${window.location.origin}${studentPagePath(messId)}`;
