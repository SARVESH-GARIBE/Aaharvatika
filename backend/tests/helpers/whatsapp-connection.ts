import type { PrismaClient } from "../../src/config/database.js";
import { createTokenCipher } from "../../src/modules/whatsapp/connection-cipher.js";

export const TEST_TOKEN_KEYS = `1:${Buffer.alloc(32, 7).toString("base64")}`;

/** Registers a number to a mess, as a completed Embedded Signup would. The token is made up. */
export async function connectNumber(prisma: PrismaClient, messId: string, phoneNumberId: string, userId: string, token = `EAAG-test-token-for-${phoneNumberId}`, metaAppKey = "default") {
  const sealed = createTokenCipher(TEST_TOKEN_KEYS).encrypt(messId, token);
  return prisma.whatsAppConnection.create({
    data: {
      messId,
      wabaId: `9${phoneNumberId}`,
      phoneNumberId,
      metaAppKey,
      displayPhoneNumber: "+91 90000 00000",
      tokenCiphertext: sealed.ciphertext,
      tokenNonce: sealed.nonce,
      tokenTag: sealed.authTag,
      keyVersion: sealed.keyVersion,
      connectedById: userId,
    },
  });
}
