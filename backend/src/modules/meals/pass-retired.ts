import { AppError } from "../../shared/errors/app-error.js";

/**
 * Dine-in meal collection no longer uses a QR pass carried by the student: the kitchen confirms the student on its own
 * screen (modules/dine-in). The routes that issued or scanned a pass answer 410 so an old client or bookmark gets a clear
 * reason. Nothing is deleted: passes, collections, voids and their audit trail stay readable, and the issue/collect
 * services remain because the kitchen confirmation is built on them.
 */
export const mealPassRetired = () => new AppError(410, "MEAL_PASS_RETIRED", "Student meal passes are no longer used. The kitchen confirms your meal at the counter");
