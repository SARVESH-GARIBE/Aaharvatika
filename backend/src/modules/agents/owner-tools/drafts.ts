import type { PrismaClient } from "../../../config/database.js";
import type { Prisma } from "../../../generated/prisma/client.js";

/**
 * A change the messwala started but has not given every detail for ("Add a student" → name → number → plan). One per
 * linked number and mess: starting another replaces it. Nothing in a draft has been done, and a draft never skips the
 * confirmation: when it is complete it becomes the same pending action every change goes through.
 */
export const DRAFT_TTL_MINUTES = 15;

export type DraftValues = Record<string, unknown>;
export interface Draft {
  tool: string;
  /** The detail they were last asked for. */
  pending: string | null;
  values: DraftValues;
}

type Db = Pick<PrismaClient, "whatsAppOwnerDraft">;

export async function loadDraft(db: Db, linkId: string, messId: string, now: Date): Promise<Draft | null> {
  const row = await db.whatsAppOwnerDraft.findUnique({ where: { linkId_messId: { linkId, messId } } });
  if (!row || row.expiresAt <= now) return null;
  return { tool: row.tool, pending: row.pending, values: row.values as DraftValues };
}

export async function saveDraft(db: Db, linkId: string, messId: string, draft: Draft, now: Date): Promise<void> {
  const data = { tool: draft.tool, pending: draft.pending, values: draft.values as Prisma.InputJsonObject, updatedAt: now, expiresAt: new Date(now.getTime() + DRAFT_TTL_MINUTES * 60_000) };
  await db.whatsAppOwnerDraft.upsert({ where: { linkId_messId: { linkId, messId } }, create: { linkId, messId, ...data }, update: data });
}

export async function clearDraft(db: Db, linkId: string, messId: string, tool?: string): Promise<boolean> {
  return (await db.whatsAppOwnerDraft.deleteMany({ where: { linkId, messId, ...(tool ? { tool } : {}) } })).count > 0;
}
