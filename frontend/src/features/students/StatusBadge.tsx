import type { StudentStatus } from "@aaharvatika/shared";
import { Badge, type BadgeTone } from "../../components/ui/Badge";

const STATUS: Record<StudentStatus, { label: string; tone: BadgeTone }> = {
  ACTIVE: { label: "Active", tone: "success" },
  INACTIVE: { label: "Deactivated", tone: "neutral" },
  WRONG_NUMBER: { label: "Wrong number", tone: "warning" },
};

export function StudentStatusBadge({ status }: { status: StudentStatus }) {
  const { label, tone } = STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function WhatsAppBadge({ confirmed }: { confirmed: boolean }) {
  return <Badge tone={confirmed ? "success" : "info"}>{confirmed ? "WhatsApp confirmed" : "Not confirmed"}</Badge>;
}
