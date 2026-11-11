import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { rateLimitBuckets } from "../db/schema";
import { config } from "../config";

/**
 * Self-hosted proof-of-work security check for public forms (no third-party
 * service). It adds friction for scripts; it does not prove a human.
 *
 * The server picks a secret number n ≤ max and publishes
 * `challenge = SHA-256(salt + n)` with the salt, max and expiry, signed with
 * AUTH_SECRET. The browser (assets/captcha.js) tries numbers until the hash
 * matches (on average max/2 hashes) and submits the number; the server checks
 * the signature, the expiry and one hash, and records the challenge as used.
 *
 * Usage in a page: render `<CaptchaField challenge={issueChallenge()} locale={…} />`
 * (captcha-field.tsx) inside `<form data-captcha>`, pass `scripts={[CAPTCHA_SCRIPT]}`
 * to PublicLayout, and on submit call `verifySolution(db, body[CAPTCHA_FIELD])`.
 */

/** Name of the hidden input that carries the solution. */
export const CAPTCHA_FIELD = "_captcha";
/** The browser script, for `PublicLayout scripts`. */
export const CAPTCHA_SCRIPT = "captcha.js";
/** Where the script fetches a fresh challenge when one expires. */
export const CAPTCHA_REFRESH_PATH = "/public/captcha/challenge";
/** Challenges expire after ten minutes. */
export const CAPTCHA_LIFETIME_SECONDS = 600;

const PURPOSE = "public-captcha";
const USED_PREFIX = "captcha:";

export type CaptchaChallenge = {
  /** `salt.challenge.max.expires.signature`, as the browser script reads it. */
  token: string;
  expiresAt: Date;
  /** Seconds until expiry at issue time (the browser uses its own clock from here). */
  expiresIn: number;
  difficulty: number;
};

export type CaptchaFailure = "missing" | "malformed" | "tampered" | "expired" | "wrong" | "reused";
export type CaptchaVerification = { ok: true } | { ok: false; reason: CaptchaFailure };

function sign(payload: string): string {
  return createHmac("sha256", config().AUTH_SECRET).update(`${PURPOSE}\n${payload}`).digest("base64url");
}

/** Issues a signed challenge. `difficulty` (the largest number) defaults to PUBLIC_CAPTCHA_DIFFICULTY. */
export function issueChallenge(options: { difficulty?: number; now?: number } = {}): CaptchaChallenge {
  const now = options.now ?? Date.now();
  const max = Math.max(1, Math.floor(options.difficulty ?? config().PUBLIC_CAPTCHA_DIFFICULTY));
  const salt = randomBytes(16).toString("hex");
  const secret = randomInt(max + 1);
  const challenge = createHash("sha256").update(`${salt}${secret}`).digest("hex");
  const expires = Math.floor(now / 1000) + CAPTCHA_LIFETIME_SECONDS;
  const payload = `${salt}.${challenge}.${max}.${expires}`;
  return {
    token: `${payload}.${sign(payload)}`,
    expiresAt: new Date(expires * 1000),
    expiresIn: Math.max(0, expires - Math.floor(now / 1000)),
    difficulty: max,
  };
}

const SOLUTION =
  /^([0-9a-f]{32})\.([0-9a-f]{64})\.([0-9]{1,9})\.([0-9]{1,12})\.([A-Za-z0-9_-]{43})\.([0-9]{1,9})$/;

/**
 * Checks a submitted solution (`token.number`, the value of CAPTCHA_FIELD):
 * signature, expiry, the work, and single use. A valid solution is recorded
 * as used until it expires (in rate_limit_buckets, cleaned up hourly), in
 * `db`, so a rolled-back transaction leaves the solution unused.
 */
export async function verifySolution(
  db: DbOrTx,
  payload: unknown,
  now: number = Date.now(),
): Promise<CaptchaVerification> {
  if (typeof payload !== "string" || payload.trim() === "") return { ok: false, reason: "missing" };
  const match = SOLUTION.exec(payload.trim());
  if (!match) return { ok: false, reason: "malformed" };
  const [, salt, challenge, max, expires, signature, number] = match as unknown as string[];
  const expected = Buffer.from(sign(`${salt}.${challenge}.${max}.${expires}`));
  const actual = Buffer.from(signature!);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, reason: "tampered" };
  }
  const expiresAt = Number(expires) * 1000;
  if (expiresAt <= now) return { ok: false, reason: "expired" };
  if (Number(number) > Number(max)) return { ok: false, reason: "wrong" };
  const digest = createHash("sha256")
    .update(`${salt}${Number(number)}`)
    .digest();
  if (!timingSafeEqual(digest, Buffer.from(challenge!, "hex"))) return { ok: false, reason: "wrong" };
  const used = await db.execute<{ key: string }>(sql`
    insert into ${rateLimitBuckets} (key, count, reset_at)
    values (${USED_PREFIX + salt}, 1, ${new Date(expiresAt).toISOString()}::timestamptz)
    on conflict (key) do nothing
    returning key`);
  if (used.rows.length === 0) return { ok: false, reason: "reused" };
  return { ok: true };
}
