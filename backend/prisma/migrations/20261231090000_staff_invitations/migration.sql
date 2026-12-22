-- Kitchen-staff invitations (a one-time link). Adds one table; changes no existing data.
CREATE TABLE "staff_invitations" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "phone" VARCHAR(16) NOT NULL,
    -- Only the hash of the link is kept.
    "token_hash" CHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_by" UUID,
    "member_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "staff_invitations_pkey" PRIMARY KEY ("id"),
    -- Accepted means all three facts, and an invitation is never both accepted and revoked.
    CONSTRAINT "staff_invitations_accepted_chk" CHECK (("accepted_at" IS NULL) = ("accepted_by" IS NULL) AND ("accepted_at" IS NULL) = ("member_id" IS NULL)),
    CONSTRAINT "staff_invitations_one_end_chk" CHECK ("accepted_at" IS NULL OR "revoked_at" IS NULL)
);

CREATE UNIQUE INDEX "staff_invitations_token_hash_key" ON "staff_invitations"("token_hash");
CREATE UNIQUE INDEX "staff_invitations_mess_id_id_key" ON "staff_invitations"("mess_id", "id");
CREATE UNIQUE INDEX "staff_invitations_mess_id_member_id_key" ON "staff_invitations"("mess_id", "member_id");
CREATE INDEX "staff_invitations_mess_id_created_at_idx" ON "staff_invitations"("mess_id", "created_at");
-- At most one open invitation per mess and phone; a new one replaces (revokes) the old one first.
CREATE UNIQUE INDEX "staff_invitations_one_open" ON "staff_invitations"("mess_id", "phone") WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;

ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_accepted_by_fkey" FOREIGN KEY ("accepted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
