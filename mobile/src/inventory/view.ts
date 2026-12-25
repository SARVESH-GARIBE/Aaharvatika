import { STOCK_UNIT_LABELS, type InventoryBatchView, type StockMovementKind, type StockUnit } from "@aaharvatika/shared";
import type { Tone } from "../today/view";

export const unitLabel = (unit: StockUnit) => STOCK_UNIT_LABELS[unit];

/** "12.5 kg": the server's decimal text, trimmed of needless trailing zeros. */
export function qty(value: string, unit: StockUnit): string {
  const t = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return `${t} ${unitLabel(unit)}`;
}

export const KIND_LABEL: Record<StockMovementKind, string> = { PURCHASE: "Purchase", STOCK_IN: "Stock in", USAGE: "Used", WASTAGE: "Wasted", ADJUSTMENT: "Count" };

export const BATCH_STATE: Record<InventoryBatchView["state"], { label: string; tone: Tone }> = {
  EXPIRED: { label: "Expired", tone: "danger" },
  EXPIRING: { label: "Expires soon", tone: "warning" },
  LATER: { label: "Fresh", tone: "success" },
};

/** The kinds the owner can record by hand from the phone, in the order they are offered. */
export const RECORD_KINDS: { value: Exclude<StockMovementKind, "STOCK_IN">; label: string }[] = [
  { value: "PURCHASE", label: "Purchase" },
  { value: "USAGE", label: "Used" },
  { value: "WASTAGE", label: "Wasted" },
  { value: "ADJUSTMENT", label: "Count" },
];
