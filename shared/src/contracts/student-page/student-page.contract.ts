import { z } from "zod";
import { calendarDateSchema } from "../menu/menu.contract.js";
import type { MealRequestKind, MealRequestStatus } from "../meal-requests/meal-requests.contract.js";

/**
 * The student's own page: today's and tomorrow's meals, changes they make themselves, and feedback. It is reached from
 * the QR code on the mess's wall (the same for everyone: the student signs in once) or from the private link in the
 * "your tiffin has arrived" message (one student's).
 */
export const STUDENT_PAGE = {
  /** How long the private link in an arrival message opens the page. */
  linkTtlHours: 24,
  tokenPattern: /^[A-Za-z0-9_-]{43}$/,
  maxAddOnQuantity: 10,
  maxRequestLength: 200,
  maxCommentLength: 500,
} as const;

/** The path of the page for one mess; the same address is printed in the wall QR code. */
export const studentPagePath = (messId: string) => `/student?mess=${encodeURIComponent(messId)}`;
/** The secret follows the #, which browsers never send to a server or write to its logs. */
export const studentLinkPath = (token: string) => `/student/open#${token}`;

export const openStudentLinkSchema = z.strictObject({ token: z.string().regex(STUDENT_PAGE.tokenPattern, "This link is not valid") });
export type OpenStudentLinkRequest = z.output<typeof openStudentLinkSchema>;
export interface OpenStudentLinkResponse {
  memberships: { membershipId: string; messId: string; messName: string; displayName: string }[];
  /** The mess the link belongs to. */
  messId: string;
}

/** Shown on the sign-in page after scanning the wall QR code: where to send LOGIN. */
export interface PublicStudentPageInfo {
  messName: string;
  whatsappNumber: string | null;
  /** Opens that chat with LOGIN already typed. */
  whatsappUrl: string | null;
}

/** OPEN: changes may be made. NOT_ON_PLAN: the student is not down for this meal. */
export type StudentMealState = "OPEN" | "NOT_ON_PLAN" | "SKIPPED" | "COLLECTED" | "DELIVERED" | "CLOSED" | "OVER";

export interface StudentMealChange {
  id: string;
  kind: MealRequestKind;
  status: MealRequestStatus;
  label: string;
  /** What it adds to the monthly bill. Null: nothing. */
  pricePaise: number | null;
  note: string | null;
  canCancel: boolean;
}

export interface StudentMealView {
  date: string;
  mealTypeId: string;
  name: string;
  note: string | null;
  dishes: { name: string; description: string | null }[];
  startsAt: string;
  endsAt: string;
  state: StudentMealState;
  /** Swaps and add-ons are accepted at once until then. */
  changeUntil: string | null;
  canChange: boolean;
  /** A written request may still be sent to the messwala. */
  canAsk: boolean;
  /** Free swaps the messwala offers. left: how many remain that day; null = no limit. */
  swaps: { id: string; name: string; left: number | null }[];
  addOns: { itemId: string; name: string; unitPricePaise: number }[];
  changes: StudentMealChange[];
  feedback: { rating: number; comment: string | null } | null;
  canRate: boolean;
}

export interface StudentMealsResponse {
  messName: string;
  timeZone: string;
  businessDate: string;
  /** Yesterday's (to rate), today's and tomorrow's published meals, in order. */
  meals: StudentMealView[];
}

const mealRef = { date: calendarDateSchema, mealTypeId: z.uuid({ message: "Invalid meal" }) };

export const customizeMealSchema = z
  .strictObject({
    ...mealRef,
    /** One free swap from the messwala's list. */
    alternativeId: z.uuid({ message: "Invalid option" }).nullable().default(null),
    addOns: z
      .array(
        z.strictObject({
          itemId: z.uuid({ message: "Invalid item" }),
          quantity: z.number().int().min(1).max(STUDENT_PAGE.maxAddOnQuantity),
          /** The price the student was shown. If it has changed since, nothing is charged. */
          unitPricePaise: z.number().int().min(0),
        }),
      )
      .max(10)
      .default([])
      .refine((v) => new Set(v.map((a) => a.itemId)).size === v.length, "Name each item once"),
    /** Anything else: needs the messwala's approval. */
    request: z.string().trim().min(3, "Write a few words").max(STUDENT_PAGE.maxRequestLength).nullable().default(null),
  })
  .refine((v) => v.alternativeId !== null || v.addOns.length > 0 || v.request !== null, "Choose at least one change");
export type CustomizeMealRequest = z.output<typeof customizeMealSchema>;

/** ACCEPTED: done. WAITING: the messwala must approve it. REFUSED: nothing was changed for this one. */
export interface CustomizeMealResult {
  label: string;
  outcome: "ACCEPTED" | "WAITING" | "REFUSED";
  message: string | null;
}
export interface CustomizeMealResponse {
  results: CustomizeMealResult[];
}

export const mealFeedbackSchema = z.strictObject({
  ...mealRef,
  rating: z.number().int().min(1).max(5),
  comment: z
    .string()
    .trim()
    .max(STUDENT_PAGE.maxCommentLength)
    .nullable()
    .default(null)
    .transform((v) => v || null),
});
export type MealFeedbackRequest = z.output<typeof mealFeedbackSchema>;

// ── The messwala's view ──────────────────────────────────────────────────────────────────────────────────────────

export const FEEDBACK_PERIODS = [7, 30, 90] as const;
export const mealFeedbackQuerySchema = z.object({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).default(7) });

export interface MealFeedbackItem {
  id: string;
  studentName: string;
  date: string;
  mealName: string;
  rating: number;
  comment: string | null;
}
export interface MealFeedbackResponse {
  from: string;
  to: string;
  count: number;
  /** One decimal. Null when nobody has rated a meal. */
  average: number | null;
  meals: { mealName: string; count: number; average: number }[];
  /** Newest first, at most 100. */
  items: MealFeedbackItem[];
}
