/**
 * DEVELOPMENT ONLY: simulate ONE verified inbound WhatsApp message, then run the send queue once with the MOCK
 * provider and print what would have been sent. There is no real webhook yet (it needs Meta credentials and the
 * provider's signature verification). Refused when NODE_ENV is "production".
 *
 *   npm run whatsapp:inbound -w @aaharvatika/backend -- <phone E.164> "<text>"     e.g. +919876543210 "JOIN ABCD-EFGH"
 *
 * Prints a pass token if one is "sent" (it is not stored). Nothing reaches a real phone.
 */
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createMealsService } from "../modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../modules/whatsapp/dispatcher.js";
import { createMockProvider } from "../modules/whatsapp/provider.js";
import { createWhatsAppService } from "../modules/whatsapp/whatsapp.service.js";

if (process.env["NODE_ENV"] === "production") {
  console.error("whatsapp:inbound is a development tool and refuses to run in production.");
  process.exit(1);
}

const [from, text] = process.argv.slice(2);
if (!from || text === undefined) {
  console.error('Usage: whatsapp:inbound <phone E.164> "<text>"');
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
const provider = createMockProvider();
try {
  const result = await createWhatsAppService(prisma).handleInbound({ providerMessageId: `dev-${randomUUID()}`, from, text });
  console.log(`Inbound: ${result.outcome}`);
  const sent = await createWhatsAppDispatcher(prisma, provider, createMealsService(prisma)).run();
  console.log(`Queue: ${JSON.stringify(sent)}`);
  for (const m of provider.sent) console.log(`Mock send: ${JSON.stringify({ ...m, to: `…${m.to.slice(-4)}` })}`);
} finally {
  await prisma.$disconnect();
}
