import { z } from "zod";
import { MESS_ROLES, STAFF_ROLES } from "../../permissions.js";
import { emailSchema, phoneSchema } from "../auth/auth.contract.js";

export const messIdParamSchema = z.object({
  messId: z.uuid({ message: "Invalid mess id" }),
});

export const memberParamsSchema = z.object({
  messId: z.uuid({ message: "Invalid mess id" }),
  memberId: z.uuid({ message: "Invalid member id" }),
});

/**
 * An IANA time zone such as "Asia/Kolkata" or "America/New_York". The server confirms against the
 * database's own zone list (the database converts local times to instants), so this only rejects
 * obviously malformed input early.
 */
export const timeZoneSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^(UTC|[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)+)$/, "Enter an IANA time zone such as Asia/Kolkata");

/** Messes operate in Maharashtra only: the city is chosen from this list (all of it is Asia/Kolkata time). */
export const MAHARASHTRA_CITIES = [
  "Ahmednagar",
  "Akola",
  "Amravati",
  "Aurangabad",
  "Baramati",
  "Beed",
  "Bhandara",
  "Bhiwandi",
  "Buldhana",
  "Chandrapur",
  "Dhule",
  "Gadchiroli",
  "Gondia",
  "Hingoli",
  "Ichalkaranji",
  "Jalgaon",
  "Jalna",
  "Kalyan-Dombivli",
  "Karad",
  "Kolhapur",
  "Latur",
  "Lonavala",
  "Malegaon",
  "Mira-Bhayandar",
  "Mumbai",
  "Nagpur",
  "Nanded",
  "Nandurbar",
  "Nashik",
  "Navi Mumbai",
  "Osmanabad",
  "Palghar",
  "Panvel",
  "Parbhani",
  "Pimpri-Chinchwad",
  "Pune",
  "Ratnagiri",
  "Sangli",
  "Satara",
  "Sindhudurg",
  "Solapur",
  "Thane",
  "Vasai-Virar",
  "Wardha",
  "Washim",
  "Yavatmal",
] as const;
export type MaharashtraCity = (typeof MAHARASHTRA_CITIES)[number];

export const citySchema = z.enum(MAHARASHTRA_CITIES, { message: "Choose a city in Maharashtra" });

export const createMessRequestSchema = z.object({
  name: z.string().trim().min(1, "Mess name is required").max(120),
  /** The zone the mess's service times are written in. Optional: defaults to Asia/Kolkata. Fixed afterwards. */
  timeZone: timeZoneSchema.optional(),
  /** Optional so older clients keep working; the panel always sends it. */
  city: citySchema.optional(),
});

export const setMessCityRequestSchema = z.object({ city: citySchema });
export type SetMessCityRequest = z.infer<typeof setMessCityRequestSchema>;
export type CreateMessRequest = z.infer<typeof createMessRequestSchema>;

/** Staff sign in to a panel, so they are added by the email of their existing account. */
const addStaffSchema = z.object({
  role: z.enum(STAFF_ROLES),
  email: emailSchema,
});

/**
 * Students use WhatsApp and have no dashboard account: they are added by phone number.
 * If that phone already belongs to a person (e.g. a student of another mess), the same
 * identity is reused; `name` is how THIS mess knows them.
 */
const addStudentSchema = z.object({
  role: z.literal("STUDENT"),
  phone: phoneSchema,
  name: z.string().trim().min(1, "Name is required").max(100),
  /** The wrong-number membership this corrects. Links the records; moves no history. */
  replacesMemberId: z.uuid({ message: "Invalid member id" }).optional(),
  /** Required if this number was marked wrong in this mess before: starts a NEW, empty membership. */
  acknowledgePreviousWrongNumber: z.literal(true).optional(),
});

export const addMemberRequestSchema = z.discriminatedUnion("role", [addStaffSchema, addStudentSchema]);
export type AddMemberRequest = z.infer<typeof addMemberRequestSchema>;

/** Only staff roles can be changed; a student membership keeps its role. */
export const changeMemberRoleRequestSchema = z.object({
  role: z.enum(STAFF_ROLES),
});
export type ChangeMemberRoleRequest = z.infer<typeof changeMemberRoleRequestSchema>;

/**
 * Reactivation must state the role, so previous powers never come back silently.
 * A student can only come back as a student, and staff only as staff.
 */
export const reactivateMemberRequestSchema = z.object({
  role: z.enum(MESS_ROLES),
});
export type ReactivateMemberRequest = z.infer<typeof reactivateMemberRequestSchema>;

export const listMembersQuerySchema = z.object({
  /** Include deactivated members (default: active only). */
  includeInactive: z.enum(["true", "false"]).default("false"),
});

export interface MessResponse {
  id: string;
  name: string;
  status: "PENDING" | "ACTIVE" | "SUSPENDED";
  timeZone: string;
  /** One of MAHARASHTRA_CITIES, or null when none has been chosen yet. */
  city: string | null;
  createdAt: string;
}

export interface MemberResponse {
  /** Membership id. The global user id is deliberately not exposed. */
  id: string;
  /** The name this mess uses for the member. */
  name: string;
  /** Staff only. */
  email: string | null;
  /** Students only (staff phones are not exposed). */
  phone: string | null;
  role: (typeof MESS_ROLES)[number];
  createdAt: string;
  /** Null while active. */
  deactivatedAt: string | null;
  /** Set if the phone number was marked wrong. Such a membership can never be reactivated. */
  wrongNumberAt: string | null;
  /** The wrong-number membership this one replaced, if any. */
  replacesMemberId: string | null;
}
