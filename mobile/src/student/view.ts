import type { DeliveryPublicStatus, EtaUnavailableReason } from "@aaharvatika/shared";
import type { Tone } from "../today/view";

export const DELIVERY_STATUS: Record<DeliveryPublicStatus, { text: string; tone: Tone; help: string }> = {
  NOT_STARTED: { text: "Planned", tone: "info", help: "Your delivery is planned. The partner has not set out yet." },
  ON_THE_WAY: { text: "On the way", tone: "success", help: "Your delivery is on its way." },
  DELIVERED: { text: "Delivered", tone: "warning", help: "The partner marked your meal delivered. Please confirm you received it." },
  CONFIRMED: { text: "Received", tone: "success", help: "You confirmed this delivery. Thank you." },
  CANCELLED: { text: "Cancelled", tone: "danger", help: "This delivery was cancelled. Ask your mess." },
  ENDED_WITHOUT_DELIVERY: { text: "Not delivered", tone: "danger", help: "The run ended before reaching you. Ask your mess." },
};

export const ETA_REASON: Record<EtaUnavailableReason, string> = {
  NOT_ON_THE_WAY: "",
  NO_LOCATION: "The partner's position is not available yet.",
  STALE_LOCATION: "The partner's last position is too old to estimate.",
  NO_DESTINATION: "Your address has no map point, so no time can be estimated.",
  OTHER_STOPS_FIRST: "Other deliveries come before yours.",
  NO_RECENT_SPEED: "Not enough movement yet to estimate.",
  TOO_FAR: "The partner is too far away for a reliable estimate.",
};
