/**
 * AES-256-GCM for students' QR tokens at rest. Keys come from STUDENT_QR_ENCRYPTION_KEYS, in the format of the UPI
 * keys ("1:<base64 of 32 bytes>", comma-separated when rotating): the highest version encrypts, all listed decrypt.
 * The mess id and key version are authenticated, so a value copied into another mess's row fails to decrypt.
 * Nothing thrown from here contains a key, a token or ciphertext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { parseUpiKeys } from "../upi/upi-cipher.js";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedQrToken {
  tokenCiphertext: Uint8Array<ArrayBuffer>;
  tokenNonce: Uint8Array<ArrayBuffer>;
  tokenAuthTag: Uint8Array<ArrayBuffer>;
  keyVersion: number;
}

export interface StudentQrCipher {
  encrypt(messId: string, token: string): EncryptedQrToken;
  /** Throws if the value was altered, belongs to another mess or needs a key we do not have. */
  decrypt(messId: string, value: EncryptedQrToken): string;
}

const aad = (messId: string, keyVersion: number) => Buffer.from(`aaharvatika:student-qr:${messId.toLowerCase()}:${keyVersion}`, "utf8");

export function createStudentQrCipher(value: string): StudentQrCipher {
  const parsed = parseUpiKeys(value);
  if ("problem" in parsed) throw new Error(`STUDENT_QR_ENCRYPTION_KEYS ${parsed.problem}`);
  const { keys } = parsed;
  const current = Math.max(...keys.keys());
  return {
    encrypt(messId, token) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, keys.get(current)!, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad(messId, current));
      const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
      return { tokenCiphertext: new Uint8Array(ciphertext), tokenNonce: new Uint8Array(nonce), tokenAuthTag: new Uint8Array(cipher.getAuthTag()), keyVersion: current };
    },
    decrypt(messId, { tokenCiphertext, tokenNonce, tokenAuthTag, keyVersion }) {
      const key = keys.get(keyVersion);
      // Length checks first: GCM would otherwise accept a truncated tag.
      if (!key || tokenNonce.length !== NONCE_BYTES || tokenAuthTag.length !== TAG_BYTES) throw new Error("A stored student QR code could not be decrypted");
      const decipher = createDecipheriv(ALGORITHM, key, tokenNonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(aad(messId, keyVersion));
      decipher.setAuthTag(tokenAuthTag);
      return Buffer.concat([decipher.update(tokenCiphertext), decipher.final()]).toString("utf8");
    },
  };
}
