-- Assistant usage counts per user, mess and day. No message text is ever stored.
CREATE TABLE "assistant_usage" (
    "user_id" UUID NOT NULL,
    "mess_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_usage_pkey" PRIMARY KEY ("user_id","mess_id","day")
);

CREATE INDEX "assistant_usage_mess_id_day_idx" ON "assistant_usage"("mess_id", "day");

ALTER TABLE "assistant_usage" ADD CONSTRAINT "assistant_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "assistant_usage" ADD CONSTRAINT "assistant_usage_mess_id_fkey" FOREIGN KEY ("mess_id") REFERENCES "messes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
