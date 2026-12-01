import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Prisma 7 does not load .env files by itself. Use Node's built-in loader
// (no dotenv dependency). Variables already set in the environment win.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Development data only; the script refuses production and non-"_dev" databases.
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Migrations may use a separate, more privileged role (MIGRATION_DATABASE_URL)
    // so the running app can use a least-privilege role (DATABASE_URL).
    // See docs/DATABASE.md → Database roles. Locally both may be the same.
    // Read without requiring it, so `prisma generate` works in builds that have no
    // database; commands that need one fail clearly if it is unset.
    url: process.env["MIGRATION_DATABASE_URL"] || process.env["DATABASE_URL"] || "",
  },
});
