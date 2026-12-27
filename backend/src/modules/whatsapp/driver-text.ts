import type { PartnerStopView, PartnerTripView } from "@aaharvatika/shared";

/**
 * What a delivery partner reads over WhatsApp. Built at send time from the partner's own live trips (never stored), in
 * plain English. Only the partner's own assignments ever reach these functions.
 */
export const driverHelpText = (mess: string) =>
  `${mess} · deliveries\nTRIPS: your trips and next stops\nSTART (or START 2): start a trip\nDELIVERED (or DELIVERED 3): mark the next stop, or stop number 3, delivered\nDELAY TRAFFIC (or VEHICLE, WEATHER, KITCHEN, ADDRESS, UNREACHABLE): report a delay\nEND: finish the running trip\nUNLINK: disconnect this number`;

export const driverLinkedText = (mess: string) => `${mess}: this number is now linked for deliveries. Send TRIPS to see yours, or HELP.`;

const pending = (t: PartnerTripView) => t.stops.filter((s) => s.status === "ASSIGNED");
const stopLine = (s: PartnerStopView) => `${s.sequence}. ${s.studentName}, ${s.address}${s.instructions ? ` (${s.instructions})` : ""}`;

/** The trips still to do (planned or running), numbered, with the next stops of the running one. */
export function tripsText(mess: string, trips: PartnerTripView[]): string {
  const open = trips.filter((t) => t.status === "PLANNED" || t.status === "ACTIVE");
  if (open.length === 0) return `${mess}: you have no trips to do right now.`;
  const lines = open.map((t, i) => {
    const total = t.stops.filter((s) => s.status !== "CANCELLED").length;
    const done = t.stops.filter((s) => s.status === "DELIVERED").length;
    return `${i + 1}. ${t.serviceDate} · ${t.status === "ACTIVE" ? "running" : "not started"} · ${done} of ${total} delivered`;
  });
  const running = open.find((t) => t.status === "ACTIVE");
  const next = running ? pending(running).slice(0, 5) : [];
  const tail = next.length ? `\nNext stops:\n${next.map(stopLine).join("\n")}` : running ? "\nAll stops are delivered. Send END to finish the trip." : "\nSend START to begin.";
  return `${mess} · your trips\n${lines.join("\n")}${tail}`;
}

/** The answer to START, DELIVERED, END and DELAY. `arg` is a fixed code; `trips` is the partner's live view. */
export function driverResultText(mess: string, code: string, trips: PartnerTripView[]): string {
  const running = trips.find((t) => t.status === "ACTIVE");
  const left = running ? pending(running).length : 0;
  switch (code) {
    case "STARTED":
      return `${mess}: trip started. ${left} stop${left === 1 ? "" : "s"} to deliver. Send TRIPS for the list.`;
    case "DELIVERED":
      return left > 0 ? `${mess}: marked delivered. ${left} stop${left === 1 ? "" : "s"} left. Next: ${stopLine(pending(running!)[0]!)}` : `${mess}: marked delivered. That was the last stop. Send END to finish the trip.`;
    case "ENDED":
      return `${mess}: trip finished. Thank you.`;
    case "DELAY_OK":
      return `${mess}: delay reported to the messwala.`;
    case "NO_TRIP":
      return `${mess}: you have no trip to start. Send TRIPS to check.`;
    case "WHICH":
      return `${mess}: you have more than one trip. Send START 1, START 2... Send TRIPS to see the list.`;
    case "NOT_ACTIVE":
      return `${mess}: no trip is running. Send START first.`;
    case "NO_STOP":
      return `${mess}: there is no such stop. Send TRIPS to see your next stops.`;
    case "ALREADY_DONE":
      return `${mess}: that stop is already delivered.`;
    case "RUNNING":
      return `${mess}: you already have a running trip. Send END before starting another.`;
    default:
      return `${mess}: that could not be done right now. Send TRIPS to check your trips.`;
  }
}

export const driverAssignedText = (mess: string, date: string, stops: number) => `${mess}: a delivery trip was assigned to you for ${date} (${stops} stop${stops === 1 ? "" : "s"}). Send TRIPS to see it, or START to begin.`;

export const driverCancelledText = (mess: string, date: string) => `${mess}: your delivery trip for ${date} was cancelled by the mess. Nothing more to do for it. Send TRIPS to see what is left.`;
export const driverEndedText = (mess: string, date: string) => `${mess}: your delivery trip for ${date} was ended by the mess. Send TRIPS to check.`;
export const driverReopenedText = (mess: string, date: string, stops: number) => `${mess}: your delivery trip for ${date} was reopened (${stops} stop${stops === 1 ? "" : "s"}). Send TRIPS to see the stops.`;
