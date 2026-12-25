const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * What a student typed as their number, as the server wants it (+91…): a plain 10-digit Indian mobile, or one with a
 * leading 0 or 91, gets +91; anything that already starts with + is left for the server's own rules to judge.
 */
export function toInternationalPhone(input: string): string {
  const t = input.replace(/[\s\-().]/g, "");
  if (t.startsWith("+")) return t;
  const m = /^(?:0|91)?([6-9]\d{9})$/.exec(t);
  return m ? `+91${m[1]}` : t;
}

/** "+919876543210" → "+91 98765 43210". Anything else is shown as it is. */
export function formatPhone(phone: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(phone);
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}

/** Paise → "₹1,23,456" or "₹1,234.50" (Indian digit grouping; paise shown only when there are some). */
export function formatPaise(paise: number): string {
  const negative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const rest = abs % 100;
  const digits = String(rupees);
  const grouped = digits.length > 3 ? `${digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${digits.slice(-3)}` : digits;
  return `${negative ? "−" : ""}₹${grouped}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}

/** "17 Dec 2026" from an instant or a "YYYY-MM-DD" business date (a plain date is not shifted by any time zone). */
export function formatDay(value: string): string {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (plain) return `${Number(plain[3])} ${MONTHS[Number(plain[2]) - 1] ?? ""} ${plain[1]}`;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : `${d.getDate()} ${MONTHS[d.getMonth()] ?? ""} ${d.getFullYear()}`;
}
