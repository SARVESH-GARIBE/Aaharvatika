import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Meal-pass eligibility under billing (approved: "active subscription required"; rollout decision R1).
 *
 * Billing is ENABLED for a date when the mess has a billing policy in effect on that date (effective_from ≤ the
 * date). Then a pass needs an active subscription covering the date whose plan schedules that meal type on that
 * weekday, OR a live (not cancelled) EXTRA_MEAL order for that student, date and meal (M4c). While billing is not enabled,
 * the earlier rule (D3) alone decides, so collection never stops for a mess that does not use billing.
 *
 * Balances and unpaid dues are NEVER read here, nor anywhere in the pass or scan path.
 */
export async function billingAllowsPass(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  input: { messId: string; memberId: string; date: string; mealTypeId: string },
): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ enabled: boolean; covered: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM billing_policies WHERE mess_id = ${input.messId}::uuid AND effective_from <= ${input.date}::date) AS enabled,
      EXISTS (
        SELECT 1 FROM subscriptions s
          JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
         WHERE s.mess_id = ${input.messId}::uuid AND s.member_id = ${input.memberId}::uuid
           AND subscription_dates(s.starts_on, s.ends_on) @> ${input.date}::date
           AND m.meal_type_id = ${input.mealTypeId}::uuid
           AND (m.weekdays::int & (1 << (extract(isodow FROM ${input.date}::date)::int - 1))) <> 0
      ) OR EXISTS (
        SELECT 1 FROM meal_adjustments a
         WHERE a.mess_id = ${input.messId}::uuid AND a.member_id = ${input.memberId}::uuid AND a.date = ${input.date}::date
           AND a.meal_type_id = ${input.mealTypeId}::uuid AND a.kind = 'EXTRA_MEAL' AND a.cancelled_at IS NULL
      ) AS covered`;
  if (!row) throw new Error("billingAllowsPass: the database returned no row");
  return !row.enabled || row.covered;
}
