import type { GuestMealStatus, GuestPaymentState } from "@aaharvatika/shared";
import type { Tone } from "../today/view";

export const STATE_LABEL: Record<GuestPaymentState, string> = { PENDING: "Not paid", PARTIAL: "Part paid", PAID: "Paid" };
export const STATE_TONE: Record<GuestPaymentState, Tone> = { PENDING: "warning", PARTIAL: "info", PAID: "success" };
export const STATUS_LABEL: Record<GuestMealStatus, string> = { REGISTERED: "Registered", COLLECTED: "Served", CANCELLED: "Cancelled" };
export const STATUS_TONE: Record<GuestMealStatus, Tone> = { REGISTERED: "info", COLLECTED: "success", CANCELLED: "danger" };
