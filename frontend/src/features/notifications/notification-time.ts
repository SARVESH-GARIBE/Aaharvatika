/** "just now", "5 min ago", "3 h ago", "Yesterday, 15:30", else "8 Dec, 15:30" (viewer's local time). */
export function notificationTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const ms = now.getTime() - at.getTime();
  if (Number.isNaN(ms)) return "";
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  const time = at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (ms < 6 * 3_600_000 && sameDay(at, now)) return `${Math.floor(ms / 3_600_000)} h ago`;
  if (sameDay(at, now)) return `Today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return `Yesterday, ${time}`;
  return `${at.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${time}`;
}
