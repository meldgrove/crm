import { Hono, type Context } from "hono";
import { isLocale, pickLocale, type Locale } from "@crm/shared/locales";
import type { AppEnv } from "../../http/env";
import { rateLimit } from "../../http/rate-limit";
import { getDb } from "../../db/client";
import { getSettings } from "../../core/settings";
import { MessagePage, PublicLayout, type Brand } from "../../public/layout";
import { readUnsubscribeToken, unsubscribeWithToken } from "../../email/unsubscribe";

/**
 * Public pages of the email module, mounted under /public:
 *
 * - `GET /public/unsubscribe?token=…` asks for confirmation (a GET never
 *   changes anything, so link scanners cannot unsubscribe anyone).
 * - `POST /public/unsubscribe` unsubscribes: the confirmation form, and
 *   one-click unsubscribe from mail clients (RFC 8058, token in the query,
 *   body `List-Unsubscribe=One-Click`).
 *
 * An invalid token gets a neutral message; no page says which address a
 * link belongs to.
 */
const pages = new Hono<AppEnv>();

const TEXT = {
  en: {
    title: "Unsubscribe",
    intro: "Do you want to stop receiving emails from {org} at this address?",
    note: "You may still get replies to messages you write to us.",
    button: "Unsubscribe",
    doneTitle: "You're unsubscribed",
    done: "You won't receive mailings from {org} at this address anymore.",
    invalidTitle: "This link doesn't work",
    invalid:
      "The unsubscribe link is incomplete or damaged. Copy the whole link from the email, or reply to the email and ask us to remove you.",
  },
  de: {
    title: "Abmelden",
    intro: "Möchtest du an diese Adresse keine E-Mails mehr von {org} erhalten?",
    note: "Antworten auf Nachrichten, die du uns schreibst, kannst du weiterhin bekommen.",
    button: "Abmelden",
    doneTitle: "Du bist abgemeldet",
    done: "Du erhältst an diese Adresse keine Mailings mehr von {org}.",
    invalidTitle: "Dieser Link funktioniert nicht",
    invalid:
      "Der Abmeldelink ist unvollständig oder beschädigt. Kopiere den ganzen Link aus der E-Mail oder antworte auf die E-Mail und bitte uns, dich auszutragen.",
  },
} satisfies Record<Locale, Record<string, string>>;

async function pageContext(c: Context<AppEnv>, requested: string | undefined) {
  const settings = await getSettings(getDb());
  const locale: Locale = isLocale(requested)
    ? requested
    : pickLocale(c.req.header("accept-language"), settings.defaultLocale);
  const brand: Brand = {
    organizationName: settings.organizationName,
    brandColor: settings.brandColor,
    logoUrl: settings.logoUrl,
    privacyPolicyUrl: settings.privacyPolicyUrl,
  };
  const t = (key: keyof (typeof TEXT)["en"]) => TEXT[locale][key].replace("{org}", settings.organizationName);
  // The token is in the URL: never cache the page. (Other sites only ever get
  // the origin as referrer: strict-origin-when-cross-origin, set for all pages.)
  c.header("Cache-Control", "no-store");
  return { locale, brand, t };
}

pages.use("/public/unsubscribe", rateLimit("unsubscribe", 30, 60));

pages.get("/public/unsubscribe", async (c) => {
  const { locale, brand, t } = await pageContext(c, c.req.query("lang"));
  const token = c.req.query("token") ?? "";
  if (!readUnsubscribeToken(token)) {
    return c.html(
      <MessagePage
        locale={locale}
        brand={brand}
        title={t("invalidTitle")}
        message={t("invalid")}
        tone="error"
      />,
      400,
    );
  }
  return c.html(
    <PublicLayout locale={locale} title={t("title")} brand={brand}>
      <section class="card">
        <h1>{t("title")}</h1>
        <p>{t("intro")}</p>
        <form method="post" action="/public/unsubscribe">
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="lang" value={locale} />
          <button type="submit" class="button">
            {t("button")}
          </button>
        </form>
        <p class="muted">{t("note")}</p>
      </section>
    </PublicLayout>,
  );
});

pages.post("/public/unsubscribe", async (c) => {
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const field = (name: string) => (typeof body[name] === "string" ? (body[name] as string) : undefined);
  const { locale, brand, t } = await pageContext(c, field("lang") ?? c.req.query("lang"));
  const token = field("token") ?? c.req.query("token") ?? "";
  const done = await unsubscribeWithToken(getDb(), token);
  if (!done) {
    return c.html(
      <MessagePage
        locale={locale}
        brand={brand}
        title={t("invalidTitle")}
        message={t("invalid")}
        tone="error"
      />,
      400,
    );
  }
  return c.html(
    <MessagePage locale={locale} brand={brand} title={t("doneTitle")} message={t("done")} tone="success" />,
  );
});

export default pages;
