import { PERMISSIONS } from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { readMessToday } from "../billing/billing-tx.js";
import { readOwnAttendance } from "../attendance/attendance.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { staffMonthText } from "../whatsapp/owner-text.js";
import { createOwnerInfoReader, OWNER_TOPIC_PERMISSION, type OwnerDataTopic } from "../whatsapp/owner-info.js";
import { createStudentInfoReader, type InfoTopic } from "../whatsapp/student-info.js";
import { createStudentTools } from "./student-tools.js";
import { createShortageTools } from "./shortage-tools.js";
import { createOwnerOperations } from "./owner-operations.js";
import type { OwnerToolOptions } from "./owner-tools/context.js";
import type { AgentTool, StudentContext } from "./tool-gate.js";

/**
 * The read-only tools. Each one is the same reader the keyword commands already use, so an assistant cannot answer
 * with more than MENU, DUES and the rest do today. The messwala's wider reads and confirmed changes are in
 * owner-operations.ts.
 */
export function createReadTools(prisma: PrismaClient, options: OwnerToolOptions = {}): AgentTool[] {
  const students = createStudentInfoReader(prisma, options);
  const owners = createOwnerInfoReader(prisma, options);

  const none = z.strictObject({});
  const whichDay = z.strictObject({ day: z.enum(["today", "tomorrow"]).default("today") });

  async function dateOf(messId: string, day: "today" | "tomorrow"): Promise<string> {
    const { businessDate } = await readMessToday(prisma, messId, options);
    return day === "tomorrow" ? addDays(businessDate, 1) : businessDate;
  }
  const info = (c: StudentContext, topic: InfoTopic, date: string | null = null) => students.render({ ...c, topic, date });

  const studentTools: AgentTool[] = [
    { role: "STUDENT", name: "my_menu", description: "The mess's published menu for today or tomorrow.", input: whichDay, run: async (c, i) => info(c, "MENU", await dateOf(c.messId, (i as z.infer<typeof whichDay>).day)) },
    { role: "STUDENT", name: "my_meal_timings", description: "Meal service times for today or tomorrow.", input: whichDay, run: async (c, i) => info(c, "TIMINGS", await dateOf(c.messId, (i as z.infer<typeof whichDay>).day)) },
    { role: "STUDENT", name: "my_dues", description: "What the person asking owes this mess.", input: none, run: (c) => info(c, "DUES") },
    { role: "STUDENT", name: "my_plan", description: "The meal plan of the person asking.", input: none, run: (c) => info(c, "PLAN") },
  ];

  const ownerTool = (name: string, topic: OwnerDataTopic, description: string): AgentTool => ({
    role: "MESSWALA",
    permission: OWNER_TOPIC_PERMISSION[topic],
    name,
    description,
    input: none,
    run: (access) => owners.render({ topic, access, date: null, arg: null }),
  });

  const search = z.strictObject({ name: z.string().trim().min(2).max(40) });
  const ownerTools: AgentTool[] = [
    ownerTool("today_summary", "TODAY", "Today's meals and collection counts."),
    ownerTool("staff_attendance", "ATTENDANCE", "Today's staff attendance."),
    ownerTool("revenue", "REVENUE", "Money received."),
    ownerTool("pending_dues", "DUES", "Students with pending dues."),
    ownerTool("low_stock", "STOCK", "Inventory that is running low."),
    ownerTool("reported_shortages", "SHORTAGES", "Meal shortages waiting for a decision."),
    { role: "MESSWALA", permission: OWNER_TOPIC_PERMISSION.MENU, name: "mess_menu", description: "The published menu for today or tomorrow.", input: whichDay, run: async (access, i) => owners.render({ topic: "MENU", access, date: await dateOf(access.messId, (i as z.infer<typeof whichDay>).day), arg: null }) },
    { role: "MESSWALA", permission: OWNER_TOPIC_PERMISSION.STUDENT, name: "find_student", description: "Look up a student of this mess by name.", input: search, run: (access, i) => owners.render({ topic: "STUDENT", access, date: null, arg: (i as z.infer<typeof search>).name }) },
  ];

  const staffTools: AgentTool[] = [
    {
      role: "KITCHEN_STAFF",
      permission: PERMISSIONS.ATTENDANCE_SELF,
      name: "my_attendance",
      description: "The attendance of the person asking: today and this month.",
      input: none,
      run: async (own) => staffMonthText(own.messName, await readOwnAttendance(prisma, own.messId, own.membershipId, (await readMessToday(prisma, own.messId, options)).businessDate)),
    },
  ];

  return [...studentTools, ...createStudentTools(prisma, options), ...staffTools, ...createShortageTools(prisma, options), ...ownerTools, ...createOwnerOperations(prisma, options).tools];
}
