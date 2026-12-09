import { Prisma } from "../../generated/prisma/client.js";

/**
 * THE eligibility rules for students, in one place (W1 correction of the D3 rule).
 *
 * Two different questions, never mixed:
 *
 *  - MEAL eligibility: may this membership be expected for meals, hold a meal pass and collect a meal?
 *    An active STUDENT membership that is not a wrong number. WhatsApp plays NO part: a student who never opted in
 *    (or opted out) keeps eating. Billing may add its own rule on top (billingAllowsPass).
 *
 *  - WhatsApp DELIVERY eligibility: may we send this membership WhatsApp messages (passes, replies)?
 *    Meal-eligible, AND the number's holder confirmed this membership (opt-in), AND has not opted out since.
 *
 * Every TypeScript check and every SQL statement that asks either question uses these definitions.
 */

export interface MealEligibilityFields {
  role: string;
  deactivatedAt: Date | null;
  wrongNumberAt: Date | null;
}

export interface WhatsAppEligibilityFields extends MealEligibilityFields {
  whatsappConfirmedAt: Date | null;
  whatsappOptedOutAt: Date | null;
}

export const isMealEligible = (m: MealEligibilityFields): boolean =>
  m.role === "STUDENT" && m.deactivatedAt === null && m.wrongNumberAt === null;

export const canReceiveWhatsApp = (m: WhatsAppEligibilityFields): boolean =>
  isMealEligible(m) && m.whatsappConfirmedAt !== null && m.whatsappOptedOutAt === null;

/** Prisma filter for meal-eligible memberships. */
export const mealEligibleWhere = { role: "STUDENT", deactivatedAt: null, wrongNumberAt: null } as const satisfies Prisma.MessMemberWhereInput;

/** Prisma filter for memberships that may receive WhatsApp messages. */
export const whatsAppEligibleWhere = {
  ...mealEligibleWhere,
  whatsappConfirmedAt: { not: null },
  whatsappOptedOutAt: null,
} as const satisfies Prisma.MessMemberWhereInput;

/** SQL predicate over an unaliased `mess_members` row: meal-eligible. */
export const MEAL_ELIGIBLE_SQL = Prisma.sql`role = 'STUDENT' AND deactivated_at IS NULL AND wrong_number_at IS NULL`;
