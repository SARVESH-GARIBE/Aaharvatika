-- CreateTable
CREATE TABLE "mess_upi_settings" (
    "mess_id" UUID NOT NULL,
    "upi_id" VARCHAR(256) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mess_upi_settings_pkey" PRIMARY KEY ("mess_id")
);

-- CreateTable
CREATE TABLE "student_bill_links" (
    "id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_bill_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "student_bill_links_token_hash_key" ON "student_bill_links"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "student_bill_links_mess_id_member_id_key" ON "student_bill_links"("mess_id", "member_id");

-- AddForeignKey
ALTER TABLE "mess_upi_settings" ADD CONSTRAINT "mess_upi_settings_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_bill_links" ADD CONSTRAINT "student_bill_links_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_bill_links" ADD CONSTRAINT "student_bill_links_mess_id_member_id_fkey" FOREIGN KEY ("mess_id", "member_id") REFERENCES "mess_members"("mess_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_bill_links" ADD CONSTRAINT "student_bill_links_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

