import type { Context } from "hono";
import type { AppEnv } from "../http/env";
import type { Locale } from "@crm/shared/locales";
import { getDb } from "../db/client";
import { consumeRateLimit } from "../http/rate-limit";
import { clientIp } from "../http/client-ip";
import { addressHash } from "../core/crypto";
import { logger } from "../logger";
import { loadBrand } from "./brand";
import { negotiateLocale, publicT, type PublicMessageKey } from "./i18n";
import { MessagePage, type Brand } from "./layout";

/** Name of the honeypot input (see `HoneypotField` in fields.tsx). */
export const HONEYPOT_FIELD = "_homepage";

/**
 * The rate-limit identity of a public visitor: a keyed hash of the client IP,
 * so the counters never store addresses. Behind a reverse proxy, set
 * TRUST_PROXY, or every visitor shares one counter.
 */
export function visitorKey(c: Context<AppEnv>): string {
  return addressHash(clientIp(c) ?? "unknown").slice(0, 32);
}

/** A parsed form body as Hono returns it from `c.req.parseBody({ all: true })`. */
export type IntakeBody = Record<string, string | File | (string | File)[]>;

type MessageStatus = 200 | 400 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503;

/**
 * Renders a public message page (MessagePage) as the response. `title` and
 * `message` are catalog keys of src/public/i18n.ts or `{ text }` for texts
 * the caller already translated. Brand and locale are loaded or negotiated
 * when not given.
 */
export async function renderMessage(
  c: Context<AppEnv>,
  options: {
    title: PublicMessageKey | { text: string };
    message: PublicMessageKey | { text: string };
    tone?: "success" | "error" | "info";
    status?: MessageStatus;
    locale?: Locale;
    brand?: Brand;
    link?: { href: string; label: string };
  },
): Promise<Response> {
  const locale = options.locale ?? negotiateLocale(c);
  const brand = options.brand ?? (await loadBrand(getDb()));
  const t = publicT(locale);
  const text = (value: PublicMessageKey | { text: string }) =>
    typeof value === "string" ? t(value) : value.text;
  c.header("cache-control", "no-store");
  return c.html(
    MessagePage({
      locale,
      brand,
      title: text(options.title),
      message: text(options.message),
      tone: options.tone ?? "info",
      link: options.link,
    }),
    options.status ?? 200,
  );
}

export type IntakeGuardOptions = {
  /** Names the rate-limit bucket, e.g. "event-registration". */
  name: string;
  /** Submissions per client IP and window. */
  limit: number;
  windowSeconds: number;
  /** Language and branding of the error page; negotiated and loaded when omitted. */
  locale?: Locale;
  brand?: Brand;
};

export type IntakeGuardResult =
  { ok: true; body: IntakeBody } | { ok: false; reason: "rate_limited" | "honeypot"; response: Response };

/**
 * The first step of every public form post: counts the submission against a
 * per-IP limit (PostgreSQL-backed, shared by every process), reads the form
 * body and rejects it when the honeypot field is filled. On failure it returns
 * a neutral, localized error page to send as is; on success the parsed body.
 *
 *   const guard = await publicIntakeGuard(c, { name: "form-submit", limit: 20, windowSeconds: 3600 });
 *   if (!guard.ok) return guard.response;
 *   const { values, errors } = parsePublicFields(fields, guard.body, locale);
 */
export async function publicIntakeGuard(
  c: Context<AppEnv>,
  options: IntakeGuardOptions,
): Promise<IntakeGuardResult> {
  const limit = await consumeRateLimit(
    getDb(),
    `public:${options.name}:${visitorKey(c)}`,
    options.limit,
    options.windowSeconds,
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return {
      ok: false,
      reason: "rate_limited",
      response: await renderMessage(c, {
        title: "tooManyRequestsTitle",
        message: "tooManyRequests",
        tone: "error",
        status: 429,
        locale: options.locale,
        brand: options.brand,
      }),
    };
  }

  const body = (await c.req.parseBody({ all: true })) as IntakeBody;
  const trap = body[HONEYPOT_FIELD];
  const filled = (Array.isArray(trap) ? trap : [trap]).some(
    (value) => typeof value === "string" && value.trim() !== "",
  );
  if (filled) {
    logger.info(
      { requestId: c.get("requestId"), guard: options.name },
      "public submission rejected: honeypot",
    );
    return {
      ok: false,
      reason: "honeypot",
      response: await renderMessage(c, {
        title: "rejectedTitle",
        message: "rejected",
        tone: "error",
        status: 400,
        locale: options.locale,
        brand: options.brand,
      }),
    };
  }
  return { ok: true, body };
}
