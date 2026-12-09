import type { Prisma } from "../../generated/prisma/client.js";
import { addDays } from "../menus/domain/calendar.js";
import type { ServiceWindow } from "../menus/domain/types.js";
import { windowsOf } from "../menus/menu-read.js";
import { positionInWindow } from "./domain.js";

export interface OpenMeal {
  date: string;
  mealTypeId: string;
  window: ServiceWindow;
}

/**
 * The meals of a mess whose collection window (service start − 30 min → end + 30 min) contains `now`: the only meals
 * a pass can be issued for. Yesterday is included because a late meal's window can run past midnight. Used by the
 * WhatsApp PASS request and the messwala's manual pass, so both offer exactly the same meals.
 */
export async function openMealsAt(tx: Pick<Prisma.TransactionClient, "$queryRaw">, messId: string, now: Date, businessDate: string): Promise<OpenMeal[]> {
  const windows = await windowsOf(tx, messId, addDays(businessDate, -1), businessDate);
  return [...windows.entries()]
    .filter(([, w]) => positionInWindow(now, w) === "INSIDE")
    .map(([key, window]) => {
      const [date, mealTypeId] = key.split("|") as [string, string];
      return { date, mealTypeId, window };
    })
    .sort((a, b) => a.window.startsAt.getTime() - b.window.startsAt.getTime());
}
