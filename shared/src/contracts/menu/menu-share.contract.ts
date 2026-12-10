import { z } from "zod";
import { calendarDateSchema, type PublishedMenusResponse } from "./menu.contract.js";

/**
 * The student-facing published-menu link: no account, no sign-in. The link carries a random token chosen
 * by the messwala (never the mess id), which can be rotated or turned off at any time.
 */
export const MENU_SHARE = {
  /** 128 random bits, base64url. */
  tokenPattern: /^[A-Za-z0-9_-]{22}$/,
  /** One week per page. */
  days: 7,
  /** How far a student may page back and ahead from the mess's today, in days. */
  maxDaysBack: 7,
  maxDaysAhead: 28,
} as const;

export const menuShareTokenSchema = z.string().regex(MENU_SHARE.tokenPattern, "Invalid link");
export const publicMenuQuerySchema = z.object({ from: calendarDateSchema.optional() });
export type PublicMenuQuery = z.output<typeof publicMenuQuerySchema>;

/** Messwala view of the link. `token` is null while the link is off. */
export interface MenuShareResponse {
  enabled: boolean;
  token: string | null;
}

/**
 * What a student sees: exactly the allow-listed published-menu read, minus the mess id. Only PUBLISHED
 * current versions; no drafts, templates, authors, history, students or staff. `range` is the week shown
 * and how far the student may page.
 */
export type PublicMenuResponse = Omit<PublishedMenusResponse, "mess"> & {
  mess: { name: string };
  range: { from: string; to: string; earliest: string; latest: string };
};
