-- Personal student dashboard links (tiffin students). Additive: one new table, nothing existing changes.
-- The raw token is never stored, only its SHA-256. One link = one membership of one mess; single use; expires.
--
-- Pre-migration check:  SELECT to_regclass('student_dashboard_links');   -- NULL
-- Post-migration check: SELECT count(*) FROM student_dashboard_links;     -- 0
-- Rollback: DROP TABLE "student_dashboard_links";   (no other object refers to it)

CREATE TABLE "student_dashboard_links" (
  "id" UUID NOT NULL,
  "mess_id" UUID NOT NULL,
  "member_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_dashboard_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_dashboard_links_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_dashboard_links_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "mess_members"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_dashboard_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- A link cannot outlive its own creation by more than a week, whatever the application says.
  CONSTRAINT "student_dashboard_links_expiry_chk" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '7 days')
);
CREATE UNIQUE INDEX "student_dashboard_links_token_hash_key" ON "student_dashboard_links"("token_hash");
CREATE INDEX "student_dashboard_links_member_id_created_at_idx" ON "student_dashboard_links"("member_id", "created_at");
