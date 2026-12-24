/**
 * The wording of a fee reminder, in one place: the preview the messwala confirms, the session message and the approved
 * template all carry exactly this text. Every value comes from the database; nothing here is a default amount or date.
 */

/** 250000 → "₹2,500"; 250050 → "₹2,500.50". */
export function rupees(paise: number): string {
  const frac = paise % 100 !== 0;
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "2026-12" → "December 2026". */
export function monthLabel(month: string): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? month : d.toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** A name safe for a message line: no control characters or line breaks. */
export const safeName = (name: string): string => name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "student";

/** The sentence with the amounts. The total is only stated when something was charged in the month. */
export function feeSentence(totalPaise: number | null, outstandingPaise: number): string {
  return totalPaise !== null && totalPaise > 0
    ? `Your total fee is ${rupees(totalPaise)}, and the outstanding amount is ${rupees(outstandingPaise)}.`
    : `The outstanding amount is ${rupees(outstandingPaise)}.`;
}

/** The full message. */
export function feeReminderText(p: { name: string; month: string; totalPaise: number | null; outstandingPaise: number }): string {
  return `Hello ${safeName(p.name)}, this is a friendly reminder that your mess fee for ${monthLabel(p.month)} is still pending. ${feeSentence(p.totalPaise, p.outstandingPaise)} Please clear your pending balance. Thank you!`;
}
