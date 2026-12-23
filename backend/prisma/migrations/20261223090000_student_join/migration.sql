-- Student Joining QR and membership requests. Adds columns and a table; widens two CHECK constraints. No data changes.

-- The QR's token. Readable so the dashboard can show the QR again; it only lets someone ASK to join.
ALTER TABLE "messes" ADD COLUMN "join_token" VARCHAR(32);
ALTER TABLE "messes" ADD COLUMN "join_token_expires_at" TIMESTAMPTZ(3);
CREATE UNIQUE INDEX "messes_join_token_key" ON "messes"("join_token");

CREATE TYPE "join_request_status" AS ENUM ('PENDING', 'VERIFIED', 'APPROVED', 'REJECTED', 'EXPIRED');

-- Kept apart from mess_members: a request is not a membership.
CREATE TABLE "join_requests" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "phone" VARCHAR(16) NOT NULL,
    "status" "join_request_status" NOT NULL DEFAULT 'PENDING',
    "code_hash" CHAR(64),
    "code_expires_at" TIMESTAMPTZ(3),
    "verified_at" TIMESTAMPTZ(3),
    "inbound_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by" UUID,
    "member_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "join_requests_pkey" PRIMARY KEY ("id"),
    -- Nothing is VERIFIED or APPROVED without the WhatsApp message that proved the number.
    CONSTRAINT "join_requests_verified_chk" CHECK ("status" NOT IN ('VERIFIED', 'APPROVED') OR ("verified_at" IS NOT NULL AND "inbound_id" IS NOT NULL)),
    CONSTRAINT "join_requests_decided_chk" CHECK ("status" NOT IN ('APPROVED', 'REJECTED') OR ("decided_at" IS NOT NULL AND "decided_by" IS NOT NULL))
);

CREATE UNIQUE INDEX "join_requests_mess_id_id_key" ON "join_requests"("mess_id", "id");
-- At most one open request per mess and phone.
CREATE UNIQUE INDEX "join_requests_one_open" ON "join_requests"("mess_id", "phone") WHERE "status" IN ('PENDING', 'VERIFIED');
CREATE INDEX "join_requests_mess_id_status_created_at_idx" ON "join_requests"("mess_id", "status", "created_at");

ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- inbound_id has no foreign key: requests are deleted after their retention period, inbound rows are not.

-- An opt-in cites exactly one piece of evidence: an invite code, or a join request.
ALTER TABLE "whatsapp_consents" ADD COLUMN "join_request_id" UUID;
ALTER TABLE "whatsapp_consents" DROP CONSTRAINT "whatsapp_consents_opt_in_chk";
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_opt_in_chk" CHECK (
  ("kind" = 'OPT_IN' AND "source" = 'STUDENT_WHATSAPP' AND (("invite_id" IS NULL) <> ("join_request_id" IS NULL)))
  OR ("kind" = 'OPT_OUT' AND "invite_id" IS NULL AND "join_request_id" IS NULL));

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'HELP', 'OTHER',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY')
         AND length("outcome") > 0);
