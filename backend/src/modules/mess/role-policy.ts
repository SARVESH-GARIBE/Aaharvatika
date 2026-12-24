import type { MessRole } from "@aaharvatika/shared";

/**
 * Who may manage whom inside one mess. Pure functions — no I/O — so the rules are easy
 * to read and test exhaustively.
 *
 *   MESSWALA       may add, change, deactivate and reactivate anyone (other messwalas, kitchen staff,
 *                  delivery partners, students) and assign any role.
 *   KITCHEN_STAFF  may not manage members.
 *   DELIVERY_PARTNER  may not manage members.
 *   STUDENT        may not manage members (and has no dashboard access at all).
 *
 * Additionally (enforced in the service):
 *   - nobody may change or deactivate THEMSELVES through these operations, which — with
 *     "only messwalas manage messwalas" — guarantees every mess keeps at least one MESSWALA;
 *   - a STUDENT membership never changes role, and no one is changed INTO a student
 *     (students are phone-only WhatsApp identities; staff are email + password accounts).
 */
const MANAGEABLE_BY: Readonly<Record<MessRole, readonly MessRole[]>> = {
  MESSWALA: ["MESSWALA", "KITCHEN_STAFF", "DELIVERY_PARTNER", "STUDENT"],
  KITCHEN_STAFF: [],
  DELIVERY_PARTNER: [],
  STUDENT: [],
};

/** May `actor` act on a member whose current role is `target`? */
export function canManageRole(actor: MessRole, target: MessRole): boolean {
  return MANAGEABLE_BY[actor].includes(target);
}

/** May `actor` give someone the role `assigned`? */
export function canAssignRole(actor: MessRole, assigned: MessRole): boolean {
  return MANAGEABLE_BY[actor].includes(assigned);
}
