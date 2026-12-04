import type { StudentStatus } from "@aaharvatika/shared";

const STATUS: Record<StudentStatus, { label: string; style: string }> = {
  ACTIVE: { label: "Active", style: "bg-emerald-100 text-emerald-900" },
  INACTIVE: { label: "Deactivated", style: "bg-slate-200 text-slate-800" },
  WRONG_NUMBER: { label: "Wrong number", style: "bg-amber-100 text-amber-900" },
};

const badge = "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium";

export function StudentStatusBadge({ status }: { status: StudentStatus }) {
  const { label, style } = STATUS[status];
  return <span className={`${badge} ${style}`}>{label}</span>;
}

export function WhatsAppBadge({ confirmed }: { confirmed: boolean }) {
  return (
    <span className={`${badge} ${confirmed ? "bg-sky-100 text-sky-900" : "bg-slate-100 text-slate-700"}`}>
      {confirmed ? "WhatsApp confirmed" : "Not confirmed"}
    </span>
  );
}
