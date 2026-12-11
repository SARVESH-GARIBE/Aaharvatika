-- Staff attendance: one row per kitchen staff member per mess date. Corrections are audited; rows are never deleted.
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT', 'ON_LEAVE');

CREATE TABLE "staff_attendance" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "marked_by_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_attendance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "staff_attendance_mess_id_member_id_date_key" ON "staff_attendance"("mess_id", "member_id", "date");
CREATE INDEX "staff_attendance_mess_id_date_idx" ON "staff_attendance"("mess_id", "date");

ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Attendance is history: corrected (audited), never deleted.
CREATE FUNCTION "staff_attendance_block_delete"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attendance records are never deleted; correct them instead'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "staff_attendance_no_delete" BEFORE DELETE ON "staff_attendance"
  FOR EACH ROW EXECUTE FUNCTION "staff_attendance_block_delete"();
