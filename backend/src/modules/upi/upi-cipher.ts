/**
 * AES-256-GCM for UPI IDs at rest. Keys come from UPI_ENCRYPTION_KEYS ("1:<base64 of 32 bytes>", comma-separated when
 * rotating); the highest version encrypts and every listed version can still decrypt.
 *
 * Each encryption gets a fresh random 96-bit nonce. The mess id and key version are authenticated as additional data,
 * so a value copied into another mess's row, or relabelled with another version, fails to decrypt.
 *
 * Nothing thrown from here contains a key, a UPI ID or ciphertext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedUpiId {
  ciphertext: Uint8Array<ArrayBuffer>;
  nonce: Uint8Array<ArrayBuffer>;
  authTag: Uint8Array<ArrayBuffer>;
  keyVersion: number;
}

export interface UpiCipher {
  /** The version new values are encrypted with. */
  readonly currentVersion: number;
  encrypt(messId: string, upiId: string): EncryptedUpiId;
  /** Throws UpiDecryptionError if the value was altered, belongs to another mess or needs a key we do not have. */
  decrypt(messId: string, value: EncryptedUpiId): string;
}

export class UpiDecryptionError extends Error {
  constructor(readonly reason: "UNKNOWN_KEY_VERSION" | "AUTHENTICATION_FAILED") {
    super(`A stored UPI ID could not be decrypted: ${reason}`);
    this.name = "UpiDecryptionError";
  }
}

/** Parses UPI_ENCRYPTION_KEYS. A problem is described without ever quoting the value. */
export function parseUpiKeys(value: string): { keys: Map<number, Buffer> } | { problem: string } {
  const keys = new Map<number, Buffer>();
  for (const entry of value.split(",")) {
    const match = /^([1-9]\d{0,5}):([A-Za-z0-9+/]{43}=)$/.exec(entry.trim());
    if (!match) return { problem: "must look like 1:<base64 of 32 random bytes>, with several keys separated by commas" };
    const version = Number(match[1]);
    const key = Buffer.from(match[2]!, "base64");
    if (key.length !== 32 || key.toString("base64") !== match[2]) return { problem: "each key must be the standard base64 of exactly 32 bytes" };
    if (keys.has(version)) return { problem: "each key version may appear only once" };
    keys.set(version, key);
  }
  return { keys };
}

const aad = (messId: string, keyVersion: number) => Buffer.from(`aaharvatika:mess-upi-id:${messId.toLowerCase()}:${keyVersion}`, "utf8");

export function createUpiCipher(value: string): UpiCipher {
  const parsed = parseUpiKeys(value);
  if ("problem" in parsed) throw new Error(`UPI_ENCRYPTION_KEYS ${parsed.problem}`);
  const { keys } = parsed;
  const currentVersion = Math.max(...keys.keys());
  return {
    currentVersion,
    encrypt(messId, upiId) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, keys.get(currentVersion)!, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad(messId, currentVersion));
      const ciphertext = Buffer.concat([cipher.update(upiId, "utf8"), cipher.final()]);
      return { ciphertext: new Uint8Array(ciphertext), nonce: new Uint8Array(nonce), authTag: new Uint8Array(cipher.getAuthTag()), keyVersion: currentVersion };
    },
    decrypt(messId, { ciphertext, nonce, authTag, keyVersion }) {
      const key = keys.get(keyVersion);
      if (!key) throw new UpiDecryptionError("UNKNOWN_KEY_VERSION");
      // Length checks first: GCM would otherwise accept a truncated tag.
      if (nonce.length !== NONCE_BYTES || authTag.length !== TAG_BYTES) throw new UpiDecryptionError("AUTHENTICATION_FAILED");
      try {
        const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(aad(messId, keyVersion));
        decipher.setAuthTag(authTag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      } catch {
        throw new UpiDecryptionError("AUTHENTICATION_FAILED");
      }
    },
  };
}

/** For display: enough to recognise your own ID, not enough to read it. `ramesh.k@okhdfcbank` → `ra•••@okhdfcbank`. */
export function maskUpiId(upiId: string): string {
  const at = upiId.lastIndexOf("@");
  if (at < 1) return "•••";
  const name = upiId.slice(0, at);
  return `${name.slice(0, name.length > 4 ? 2 : 1)}•••${upiId.slice(at)}`;
}
