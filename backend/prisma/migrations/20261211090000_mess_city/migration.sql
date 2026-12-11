-- A mess's Maharashtra city (validated by the API against MAHARASHTRA_CITIES). Nullable: existing messes have none yet.
ALTER TABLE "messes" ADD COLUMN "city" VARCHAR(64);
