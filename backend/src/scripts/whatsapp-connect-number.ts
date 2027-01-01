/**
 * Operator command: attach an already registered number (such as Meta's test number) to ONE mess, without Embedded
 * Signup. The token is read from the environment so it never lands in shell history arguments, and is stored encrypted.
 *
 *   WHATSAPP_CONNECT_TOKEN=… [WHATSAPP_CONNECT_APP_KEY=<key in WHATSAPP_EXTRA_APPS>] npm run whatsapp:connect -w @aaharvatika/backend -- <messwala email> <WABA id> <phone number id>
 *
 * A number of a second Meta app needs that app's key, so its webhook (/api/v1/whatsapp/webhook/apps/<key>) is the one that
 * may speak for it. Without the key the number belongs to the original app.
 *
 * Needs WHATSAPP_PROVIDER=meta, WHATSAPP_TOKEN_KEYS and the app secret. Writes to DATABASE_URL: check it first.
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createTokenCipher } from "../modules/whatsapp/connection-cipher.js";
import { createConnectionService } from "../modules/whatsapp/connection.service.js";
import { findSoleMesswala } from "../modules/whatsapp/operator-connect.js";
import { DEFAULT_APP_KEY, isKnownAppKey, parseExtraApps } from "../modules/whatsapp/meta-apps.js";
import { ROLE_PERMISSIONS } from "@aaharvatika/shared";

const [email, wabaId, phoneNumberId] = process.argv.slice(2);
const token = process.env["WHATSAPP_CONNECT_TOKEN"];
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (!email || !/^\d{5,32}$/.test(wabaId ?? "") || !/^\d{5,32}$/.test(phoneNumberId ?? "") || !token) {
  fail("Usage: WHATSAPP_CONNECT_TOKEN=… whatsapp:connect <messwala email> <WABA id> <phone number id>");
}
const env = loadEnv();
if (env.WHATSAPP_PROVIDER !== "meta" || !env.WHATSAPP_TOKEN_KEYS) fail("Set WHATSAPP_PROVIDER=meta and WHATSAPP_TOKEN_KEYS first");
const wantedApp = process.env["WHATSAPP_CONNECT_APP_KEY"]?.trim() || DEFAULT_APP_KEY;
const extras = parseExtraApps(env.WHATSAPP_EXTRA_APPS);
if (!("apps" in extras) || !isKnownAppKey(wantedApp, extras.apps)) fail("WHATSAPP_CONNECT_APP_KEY must be a key listed in WHATSAPP_EXTRA_APPS (or empty for the original app)");
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });

try {
  const own = await findSoleMesswala(prisma, email!);
  if (!own) fail("That email must be the messwala of exactly one active mess");
  const service = createConnectionService(prisma, {
    appSecret: env.WHATSAPP_APP_SECRET ?? "",
    graphVersion: env.WHATSAPP_GRAPH_API_VERSION,
    cipher: createTokenCipher(env.WHATSAPP_TOKEN_KEYS!),
  });
  const tenant = { messId: own!.messId, membershipId: own!.membershipId, role: "MESSWALA" as const, permissions: ROLE_PERMISSIONS.MESSWALA };
  const result = await service.connectWithToken(tenant, { token: token!, wabaId: wabaId!, phoneNumberId: phoneNumberId!, appKey: wantedApp }, { userId: own!.userId, ipAddress: undefined });
  console.log(`${own!.messName}: connected ${result.connection?.displayPhoneNumber}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
