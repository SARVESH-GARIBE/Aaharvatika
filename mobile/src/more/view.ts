import type { MembershipSummary } from "@aaharvatika/shared";
import type { Tone } from "../today/view";

export const MESS_STATUS: Record<MembershipSummary["messStatus"], { label: string; tone: Tone }> = {
  ACTIVE: { label: "Active", tone: "success" },
  PENDING: { label: "Not active", tone: "warning" },
  SUSPENDED: { label: "Suspended", tone: "danger" },
};

/** "+919876543210" shown as-is unless it is a plain Indian number. */
export const dash = (value: string | null | undefined) => (value && value.trim() ? value : "Not set");
