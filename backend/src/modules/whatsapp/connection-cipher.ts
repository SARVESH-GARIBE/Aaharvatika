/**
 * AES-256-GCM for each mess's WhatsApp business token at rest. Keys come from WHATSAPP_TOKEN_KEYS, in the same format
 * as UPI_ENCRYPTION_KEYS ("1:<base64 of 32 bytes>", comma-separated when rotating). The mess id and key version are
 * authenticated, so a token copied into another mess's row fails to decrypt. Errors never contain a key or a token.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { parseUpiKeys } from "../upi/upi-cipher.js";

export interface EncryptedToken {
  ciphertext: Uint8Array<ArrayBuffer>;
  nonce: Uint8Array<ArrayBuffer>;
  authTag: Uint8Array<ArrayBuffer>;
  keyVersion: number;
}

export interface TokenCipher {
  encrypt(messId: string, token: string): EncryptedToken;
  /** Throws if the value was altered, belongs to another mess or needs a key we do not have. */
  decrypt(messId: string, value: EncryptedToken): string;
  /**
   * The two-step verification PINs we may have set on a number: derived from our keys, so nothing is stored and the same
   * number gets the same PIN when it is connected again. Oldest key first (the one that survives rotation longest).
   */
  numberPins(phoneNumberId: string): string[];
}

const aad = (messId: string, version: number) => Buffer.from(`aaharvatika:mess-whatsapp-token:${messId.toLowerCase()}:${version}`, "utf8");

export function createTokenCipher(value: string): TokenCipher {
  const parsed = parseUpiKeys(value);
  if ("problem" in parsed) throw new Error(`WHATSAPP_TOKEN_KEYS ${parsed.problem}`);
  const { keys } = parsed;
  const current = Math.max(...keys.keys());
  return {
    numberPins(phoneNumberId) {
      return [...keys.keys()]
        .sort((a, b) => a - b)
        .map((v) => String(createHmac("sha256", keys.get(v)!).update(`aaharvatika:whatsapp-number-pin:${phoneNumberId}`).digest().readUInt32BE(0) % 1_000_000).padStart(6, "0"));
    },
    encrypt(messId, token) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keys.get(current)!, nonce, { authTagLength: 16 });
      cipher.setAAD(aad(messId, current));
      const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
      return { ciphertext: new Uint8Array(ciphertext), nonce: new Uint8Array(nonce), authTag: new Uint8Array(cipher.getAuthTag()), keyVersion: current };
    },
    decrypt(messId, { ciphertext, nonce, authTag, keyVersion }) {
      const key = keys.get(keyVersion);
      if (!key || nonce.length !== 12 || authTag.length !== 16) throw new Error("WHATSAPP_TOKEN_UNREADABLE");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
        decipher.setAAD(aad(messId, keyVersion));
        decipher.setAuthTag(authTag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      } catch {
        throw new Error("WHATSAPP_TOKEN_UNREADABLE");
      }
    },
  };
}
