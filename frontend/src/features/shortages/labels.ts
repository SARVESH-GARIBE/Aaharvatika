import type { ShortageStatus } from "@aaharvatika/shared";
import type { BadgeTone } from "../../components/ui/Badge";

export const SHORTAGE_STATUS: Record<ShortageStatus, { label: string; tone: BadgeTone }> = {
  REPORTED: { label: "Waiting for messwala", tone: "warning" },
  AUTHORIZED: { label: "Students notified", tone: "info" },
  DISMISSED: { label: "Dismissed", tone: "neutral" },
};
