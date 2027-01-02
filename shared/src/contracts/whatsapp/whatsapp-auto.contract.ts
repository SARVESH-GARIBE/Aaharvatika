import { z } from "zod";

/**
 * Messages a mess sends its students by itself, each switched on or off by the messwala. All are off until chosen.
 * They go only to enrolled students who have written to the mess's number in the last 24 hours (WhatsApp's rule for
 * messages without an approved template) and have not said STOP.
 */
export const AUTO_MESSAGE_KEYS = ["dailyMenu", "closures", "menuChanges", "feeReminders"] as const;
export type AutoMessageKey = (typeof AUTO_MESSAGE_KEYS)[number];

export const AUTO_MESSAGE_LABELS: Record<AutoMessageKey, { label: string; hint: string }> = {
  dailyMenu: { label: "Daily menu", hint: "Today's published menu, once a day from 7 am." },
  closures: { label: "Closures and holidays", hint: "When you close a day or a meal." },
  menuChanges: { label: "Menu changes", hint: "When today's or tomorrow's published menu changes or is withdrawn." },
  feeReminders: { label: "Fee reminders", hint: "To students with pending fees, at most once a week, from 10 am." },
};

export const updateAutoMessagesSchema = z.object({
  dailyMenu: z.boolean(),
  closures: z.boolean(),
  menuChanges: z.boolean(),
  feeReminders: z.boolean(),
});
export type AutoMessageSettings = z.infer<typeof updateAutoMessagesSchema>;

export interface AutoMessagesResponse {
  settings: AutoMessageSettings;
  /** Enrolled students who have not said STOP. */
  students: number;
  /** Of those, how many wrote in the last 24 hours, so a message can reach them now. */
  reachable: number;
}
