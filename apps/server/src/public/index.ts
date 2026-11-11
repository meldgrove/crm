import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../http/env";
import { getDb } from "../db/client";
import { consumeRateLimit } from "../http/rate-limit";
import eventPages from "../modules/events/public";
import formPages from "../modules/forms/public";
import emailPages from "../modules/emails/public";
import mailingPages from "../modules/mailings/public";
import { publicAssets } from "./assets";
import { CAPTCHA_REFRESH_PATH, issueChallenge } from "./captcha";
import { renderMessage, visitorKey } from "./intake";

/** Largest public form post. Answers are short; files are not accepted. */
export const PUBLIC_BODY_LIMIT = 256 * 1024;

/** Fresh security-check challenges for pages whose challenge expired. */
const captchaRoutes = new Hono<AppEnv>();
captchaRoutes.get(CAPTCHA_REFRESH_PATH, async (c) => {
  const limit = await consumeRateLimit(getDb(), `public:captcha:${visitorKey(c)}`, 60, 600);
  c.header("cache-control", "no-store");
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: { code: "rate_limited", message: "Too many requests. Try again later." } }, 429);
  }
  const challenge = issueChallenge();
  return c.json({ challenge: challenge.token, expiresIn: challenge.expiresIn });
});

/**
 * The public site: event pages and registration, forms, unsubscribe. Server
 * rendered with hono/jsx (src/public/layout.tsx), usable without JavaScript.
 * Shared building blocks: i18n.ts (languages), brand.ts, fields.tsx,
 * captcha.ts, intake.ts; see docs/public-pages.md.
 */
export function publicSite() {
  const site = new Hono<AppEnv>();
  site.use(
    "/public/*",
    bodyLimit({
      maxSize: PUBLIC_BODY_LIMIT,
      onError: (c) =>
        renderMessage(c, { title: "tooLargeTitle", message: "tooLarge", tone: "error", status: 413 }),
    }),
  );
  site.route("/", publicAssets);
  site.route("/", captchaRoutes);
  site.route("/", eventPages);
  site.route("/", formPages);
  site.route("/", emailPages);
  site.route("/", mailingPages);
  return site;
}

/**
 * Any other public address: the public "Page not found" page in the visitor's language,
 * never the staff app. Mount it after `publicSite()` and every other public route.
 */
export function publicNotFound(c: Context<AppEnv>) {
  return renderMessage(c, { title: "notFoundTitle", message: "notFound", tone: "error", status: 404 });
}
