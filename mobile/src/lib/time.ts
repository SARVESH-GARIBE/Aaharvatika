const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Thursday, 17 Dec 2026" from a business date "YYYY-MM-DD" (no time zone maths: it is already the mess's calendar day). */
export function formatBusinessDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const weekday = DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()] ?? "";
  return `${weekday}, ${d} ${MONTHS[mo - 1] ?? ""} ${y}`;
}

/** "1:30 pm" for an instant, shown in the mess's own time zone. Falls back to the raw value if the zone is unknown. */
export function formatTimeIn(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(new Date(iso)).replace(/\s?([ap])m/i, (_, a: string) => ` ${a.toLowerCase()}m`);
  } catch {
    return iso;
  }
}
