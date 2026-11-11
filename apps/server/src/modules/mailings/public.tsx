import { Hono } from "hono";
import { isLocale, pickLocale, type Locale } from "@crm/shared/locales";
import type { AppEnv } from "../../http/env";
import { rateLimit } from "../../http/rate-limit";
import { getDb } from "../../db/client";
import { getSettings } from "../../core/settings";
import { logger } from "../../logger";
import { MessagePage } from "../../public/layout";
import { loadBrand } from "../../public/brand";
import { readTrackingToken } from "./render";
import { recordOpen, resolveClick } from "./tracking";

/**
 * Public tracking routes of mailings, mounted under /public:
 *
 * - `GET /public/t/o/<token>`: the open-tracking image (a transparent GIF,
 *   always, also for invalid tokens; records the recipient's first open).
 * - `GET /public/t/c/<token>`: a tracked link. Redirects to the link at that
 *   position in the recipient's own message (never anywhere else) and
 *   records the first click. A damaged link shows a neutral page.
 */
const pages = new Hono<AppEnv>();

// 1×1 transparent GIF.
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const TEXT = {
  en: {
    title: "This link doesn't work",
    message: "The link is incomplete or damaged. Copy the whole link from the email.",
  },
  de: {
    title: "Dieser Link funktioniert nicht",
    message: "Der Link ist unvollständig oder beschädigt. Kopiere den ganzen Link aus der E-Mail.",
  },
} satisfies Record<Locale, { title: string; message: string }>;

pages.use("/public/t/*", rateLimit("mailing-tracking", 600, 60));

pages.get("/public/t/o/:token", async (c) => {
  const target = readTrackingToken(c.req.param("token").replace(/\.gif$/, ""));
  if (target?.kind === "open") {
    try {
      await recordOpen(getDb(), target.recipientId);
    } catch (error) {
      // The image is always answered; a lost open is not worth an error for the reader.
      logger.warn({ recipientId: target.recipientId, err: error }, "mailing open not recorded");
    }
  }
  return c.body(new Uint8Array(PIXEL), 200, {
    "Content-Type": "image/gif",
    "Cache-Control": "no-store, max-age=0",
  });
});

pages.get("/public/t/c/:token", async (c) => {
  const target = readTrackingToken(c.req.param("token"));
  const url = target?.kind === "click" ? await resolveClick(getDb(), target.recipientId, target.index) : null;
  c.header("Cache-Control", "no-store");
  if (url) return c.redirect(url, 302);
  const settings = await getSettings(getDb());
  const requested = c.req.query("lang");
  const locale: Locale = isLocale(requested)
    ? requested
    : pickLocale(c.req.header("accept-language"), settings.defaultLocale);
  return c.html(
    <MessagePage
      locale={locale}
      brand={await loadBrand(getDb())}
      title={TEXT[locale].title}
      message={TEXT[locale].message}
      tone="error"
    />,
    404,
  );
});

export default pages;
