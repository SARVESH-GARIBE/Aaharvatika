-- Student attendance (present / absent / on leave), one row per student and date. Read by the Attendance page; filled by data imports.
-- Adds one table; changes no existing data and touches no billing or meal collection.
CREATE TABLE "student_attendance" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_attendance_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "student_attendance_mess_id_member_id_date_key" ON "student_attendance"("mess_id", "member_id", "date");
CREATE INDEX "student_attendance_mess_id_date_idx" ON "student_attendance"("mess_id", "date");

ALTER TABLE "student_attendance" ADD CONSTRAINT "student_attendance_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_attendance" ADD CONSTRAINT "student_attendance_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_attendance" ADD CONSTRAINT "student_attendance_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
