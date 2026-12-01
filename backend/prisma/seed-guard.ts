/**
 * Whether the development seed may run. It creates demo accounts with a shared password, so it
 * must never touch real data. ALL of these must hold:
 *   1. NODE_ENV is not "production";
 *   2. ALLOW_SEED is exactly "true";
 *   3. the database name is on the allowlist.
 */

/** The one database allowed by exact name: the project's hosted (Neon) development database. */
const SEEDABLE_DATABASE = "aaharvatika";
/** Any local development database. */
const DEV_SUFFIX = "_dev";

export interface SeedGuardInput {
  nodeEnv: string;
  databaseUrl: string;
  /** The raw ALLOW_SEED variable. */
  allowSeed: string | undefined;
}

/** Why seeding is refused, or null if it is allowed. Never includes the connection string. */
export function seedRefusalReason({ nodeEnv, databaseUrl, allowSeed }: SeedGuardInput): string | null {
  // Checked first and unconditionally: nothing makes production seedable.
  if (nodeEnv === "production") {
    return "Refusing to seed: NODE_ENV=production is never seeded.";
  }
  // Exactly "true". No "TRUE", "1", "yes" or padded values: an opt-in must be unambiguous.
  if (allowSeed !== "true") {
    return "Refusing to seed: set ALLOW_SEED=true for this one command to confirm (see docs/DATABASE.md).";
  }

  let databaseName: string;
  try {
    databaseName = new URL(databaseUrl).pathname.replace(/^\//, "");
  } catch {
    return "Refusing to seed: DATABASE_URL is not a valid URL."; // the parser error would echo the password
  }
  if (databaseName !== SEEDABLE_DATABASE && !databaseName.endsWith(DEV_SUFFIX)) {
    return (
      `Refusing to seed "${databaseName}". ` +
      `Only the database "${SEEDABLE_DATABASE}" or a name ending in "${DEV_SUFFIX}" may be seeded.`
    );
  }
  return null;
}
