import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { config } from "../config";

/** Encrypts a stored credential with AES-256-GCM and ENCRYPTION_KEY. */
export function encryptSecret(plain: string): string {
  const key = Buffer.from(config().ENCRYPTION_KEY, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(stored: string): string {
  const [version, iv, tag, ciphertext] = stored.split(":");
  if (version !== "v1" || !iv || !tag || ciphertext === undefined) throw new Error("Unknown secret format");
  const key = Buffer.from(config().ENCRYPTION_KEY, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString(
    "utf8",
  );
}

/** A random URL-safe token. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** SHA-256 hex digest, for storing tokens and API keys. */
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Hash of a lowercase email address (suppressions, rate-limit keys). Not
 * keyed on purpose: the suppression list must keep matching after a change
 * of AUTH_SECRET, and it stores the address itself for administrators anyway.
 */
export function addressHash(email: string): string {
  return sha256(`address:${email.trim().toLowerCase()}`);
}

function hmac(purpose: string, value: string): string {
  return createHmac("sha256", config().AUTH_SECRET).update(`${purpose}\n${value}`).digest("base64url");
}

/** Keyed hash of a client IP for rate-limit counters: a plain hash is reversed by trying every address. */
export function clientAddressKey(ip: string): string {
  return hmac("client-address", ip).slice(0, 32);
}

/**
 * A signed, optionally expiring value for links (unsubscribe, tracking).
 * `purpose` separates link kinds so one signature cannot be reused for another.
 */
export function signValue(purpose: string, value: string, expiresAt?: Date): string {
  const payload = expiresAt ? `${value}.${Math.floor(expiresAt.getTime() / 1000)}` : value;
  const encoded = Buffer.from(payload, "utf8").toString("base64url");
  return `${encoded}.${hmac(purpose, payload)}`;
}

/** Returns the signed value, or null when the signature is wrong or expired. */
export function verifySignedValue(purpose: string, token: string, hasExpiry = false): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  let payload: string;
  try {
    payload = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const expected = Buffer.from(hmac(purpose, payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (!hasExpiry) return payload;
  const split = payload.lastIndexOf(".");
  const expires = Number(payload.slice(split + 1));
  if (split <= 0 || !Number.isFinite(expires) || expires * 1000 < Date.now()) return null;
  return payload.slice(0, split);
}

/** Constant-time comparison of two strings. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
