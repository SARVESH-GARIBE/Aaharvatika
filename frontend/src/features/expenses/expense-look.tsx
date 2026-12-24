import type { ExpenseCategory } from "@aaharvatika/shared";

/** Each category's colour pair and a simple line icon, shared by the history, the summary and one expense. */
export const CATEGORY_LOOK: Record<ExpenseCategory, { tone: string; bar: string; icon: string }> = {
  GROCERY: { tone: "bg-brand-50 text-brand-700", bar: "bg-brand-700", icon: "M6 7h12l-1 13H7zM9 7a3 3 0 0 1 6 0" },
  VEGETABLES: { tone: "bg-[#ebf6f0] text-[#1f6a49]", bar: "bg-[#1f6a49]", icon: "M5 19c0-8 6-14 14-14 0 8-6 14-14 14zM5 19l7-7" },
  DAIRY: { tone: "bg-[#eef0f7] text-[#3b4a7a]", bar: "bg-[#3b4a7a]", icon: "M9 3h6M10 3v4l-2 3v11h8V10l-2-3V3" },
  GAS_FUEL: { tone: "bg-[#fdf6e9] text-[#845a15]", bar: "bg-[#845a15]", icon: "M12 3c3 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-7 1 2 2 3 3 3 0-3-1-5 0-7z" },
  UTILITIES: { tone: "bg-[#fdf6e9] text-[#845a15]", bar: "bg-[#845a15]", icon: "M13 2 4 14h7l-1 8 9-12h-7z" },
  RENT: { tone: "bg-[#eef0f7] text-[#3b4a7a]", bar: "bg-[#3b4a7a]", icon: "M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6" },
  SALARY: { tone: "bg-[#f3ece2] text-[#5b4636]", bar: "bg-[#5b4636]", icon: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3" },
  EQUIPMENT: { tone: "bg-[#f3ece2] text-[#5b4636]", bar: "bg-[#5b4636]", icon: "M4 10h16v3a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7zM2 10h20M9 6h6" },
  MAINTENANCE: { tone: "bg-[#f3ece2] text-[#5b4636]", bar: "bg-[#5b4636]", icon: "M14.7 6.3a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3z" },
  OTHER: { tone: "bg-[#f3ece2] text-[#5b4636]", bar: "bg-[#5b4636]", icon: "M5 12h.01M12 12h.01M19 12h.01" },
};

export function CategoryIcon({ category, size = "md" }: { category: ExpenseCategory; size?: "sm" | "md" }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center ${size === "md" ? "size-10 rounded-xl" : "size-[1.875rem] rounded-[0.625rem]"} ${CATEGORY_LOOK[category].tone}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={size === "md" ? "size-[1.125rem]" : "size-[0.9375rem]"}>
        <path d={CATEGORY_LOOK[category].icon} />
      </svg>
    </span>
  );
}

/** "Dec 2026" style month name for "2026-12". */
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });

export const shiftMonth = (month: string, n: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

export const daysInMonth = (month: string) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.getUTCDate();
};
