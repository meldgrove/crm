import { Hono, type Context } from "hono";
import type { Child } from "hono/jsx";
import { raw } from "hono/html";
import { and, eq, isNull } from "drizzle-orm";
import { formSlugSchema } from "@crm/shared/api/forms";
import type { Locale } from "@crm/shared/locales";
import type { AppEnv } from "../../http/env";
import { getDb } from "../../db/client";
import { forms } from "../../db/schema";
import { logger } from "../../logger";
import { PublicLayout, type Brand } from "../../public/layout";
import { loadBrand } from "../../public/brand";
import { localizedPath, negotiateLocale, publicT } from "../../public/i18n";
import {
  FormErrorSummary,
  HoneypotField,
  parsePublicFields,
  PrivacyNotice,
  PublicFields,
  RequiredHint,
  type PublicFieldValues,
} from "../../public/fields";
import { CAPTCHA_FIELD, CAPTCHA_SCRIPT, issueChallenge, verifySolution } from "../../public/captcha";
import { CaptchaField, captchaErrorMessage } from "../../public/captcha-field";
import { publicIntakeGuard } from "../../public/intake";
import { answersFrom, publicDescriptors } from "./fields";
import { recordSubmission } from "./intake";
import type { FormRow } from "./service";

/**
 * Public pages of the forms module, mounted under /public:
 *
 * - `GET  /public/forms/:slug`       the form (published only; drafts are "not found")
 * - `POST /public/forms/:slug`       a submission (rate limit, honeypot, security check, validation)
 * - `GET  /public/forms/:slug/sent`  the thank-you page after a submission
 *
 * `?embed=1` renders a minimal page for an iframe on another website (these
 * pages allow framing, see embed.ts); `?lang=` picks the language.
 */
const pages = new Hono<AppEnv>();

/** Submissions per visitor (IP) and window, across all forms. */
export const SUBMIT_LIMIT = 30;
export const SUBMIT_WINDOW_SECONDS = 600;

const TEXTS = {
  en: {
    closedTitle: "This form is closed",
    closed: "This form isn't accepting responses right now.",
    sendAnother: "Send another response",
  },
  de: {
    closedTitle: "Dieses Formular ist geschlossen",
    closed: "Dieses Formular nimmt gerade keine Antworten an.",
    sendAnother: "Weitere Antwort senden",
  },
} satisfies Record<Locale, Record<string, string>>;

/** How a page renders: language, branding, embedded or not. */
type PageView = { locale: Locale; brand: Brand; embed: boolean };
type View = PageView & { form: FormRow };

function formPath(slug: string, embed: boolean, suffix = ""): string {
  return `/public/forms/${slug}${suffix}${embed ? "?embed=1" : ""}`;
}

async function loadForm(slug: string): Promise<FormRow | null> {
  if (!formSlugSchema.safeParse(slug).success || slug !== slug.toLowerCase()) return null;
  const [row] = await getDb()
    .select()
    .from(forms)
    .where(and(eq(forms.slug, slug), isNull(forms.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** Black or white, whichever reads better on the brand colour (WCAG relative luminance). */
function contrastColor(hex: string): string {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05 ? "#ffffff" : "#111111";
}

/**
 * The page around a form: the public site's layout, or for `?embed=1` a
 * minimal document without header and footer. Links in an embedded page open
 * in a new tab (`<base target>`); the form itself posts inside the frame.
 */
function FormLayout(props: {
  view: PageView;
  title: string;
  description?: string;
  scripts?: string[];
  languagePath?: string;
  children: Child;
}) {
  const { view } = props;
  if (!view.embed) {
    return (
      <PublicLayout
        locale={view.locale}
        title={props.title}
        description={props.description}
        brand={view.brand}
        scripts={props.scripts}
        languagePath={props.languagePath}
      >
        {props.children}
      </PublicLayout>
    );
  }
  const color = /^#[0-9a-fA-F]{6}$/.test(view.brand.brandColor) ? view.brand.brandColor : "#2563eb";
  return (
    <>
      {raw("<!doctype html>")}
      <html lang={view.locale}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="light dark" />
          <meta name="robots" content="noindex" />
          <base target="_blank" />
          <title>{`${props.title} · ${view.brand.organizationName}`}</title>
          <link rel="stylesheet" href="/public/assets/public.css" />
          <style>{`:root{--brand:${color};--brand-contrast:${contrastColor(color)}}main.container{padding-top:16px;padding-bottom:16px}`}</style>
          {(props.scripts ?? []).map((src) => (
            <script src={`/public/assets/${src}`} defer />
          ))}
        </head>
        <body class="embed">
          <main class="container">{props.children}</main>
        </body>
      </html>
    </>
  );
}

/** Plain text with line breaks as paragraphs. */
function Paragraphs(props: { text: string; class?: string }) {
  const parts = props.text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    <>
      {parts.map((part) => (
        <p class={props.class}>
          {part.split("\n").map((line, index) => (
            <>
              {index > 0 ? <br /> : null}
              {line}
            </>
          ))}
        </p>
      ))}
    </>
  );
}

type MessageStatus = 200 | 404 | 409;

function message(
  c: Context<AppEnv>,
  view: PageView,
  content: {
    title: string;
    text: string;
    tone: "success" | "error" | "info";
    link?: { href: string; label: string };
  },
  status: MessageStatus = 200,
) {
  c.header("cache-control", "no-store");
  return c.html(
    <FormLayout view={view} title={content.title}>
      <section class={`card message ${content.tone}`}>
        <h1>{content.title}</h1>
        <Paragraphs text={content.text} />
        {content.link ? (
          <p>
            <a href={content.link.href} target="_self">
              {content.link.label}
            </a>
          </p>
        ) : null}
      </section>
    </FormLayout>,
    status,
  );
}

function notFoundPage(c: Context<AppEnv>, view: PageView) {
  const t = publicT(view.locale);
  return message(c, view, { title: t("notFoundTitle"), text: t("notFound"), tone: "error" }, 404);
}

function closedPage(c: Context<AppEnv>, view: View, status: MessageStatus) {
  const texts = TEXTS[view.locale];
  return message(c, view, { title: texts.closedTitle, text: texts.closed, tone: "info" }, status);
}

function formPage(
  c: Context<AppEnv>,
  view: View,
  state: { values?: PublicFieldValues; errors?: Record<string, string> } = {},
  status: 200 | 422 = 200,
) {
  const { form, locale, brand, embed } = view;
  const t = publicT(locale);
  const fields = publicDescriptors(form.fields, form.contactMapping);
  const path = formPath(form.slug, embed);
  const captcha = form.captcha ? { "data-captcha": true } : {};
  c.header("cache-control", "no-store");
  return c.html(
    <FormLayout
      view={view}
      title={form.title}
      description={form.description?.slice(0, 300) || undefined}
      scripts={form.captcha ? [CAPTCHA_SCRIPT] : []}
      languagePath={path}
    >
      <section class="card">
        <h1>{form.title}</h1>
        {form.description ? <Paragraphs text={form.description} class="muted" /> : null}
        <FormErrorSummary locale={locale} errors={state.errors ?? {}} fields={fields} />
        <form method="post" action={localizedPath(path, locale)} target="_self" novalidate {...captcha}>
          {fields.some((field) => field.required) ? <RequiredHint locale={locale} /> : null}
          <PublicFields fields={fields} locale={locale} values={state.values} errors={state.errors} />
          <HoneypotField locale={locale} />
          {form.captcha ? <CaptchaField challenge={issueChallenge()} locale={locale} /> : null}
          <PrivacyNotice locale={locale} brand={brand} />
          <button type="submit">{t("submit")}</button>
        </form>
      </section>
    </FormLayout>,
    status,
  );
}

pages.get("/public/forms/:slug", async (c) => {
  const embed = c.req.query("embed") === "1";
  const form = await loadForm(c.req.param("slug"));
  const locale = negotiateLocale(c, form?.locale);
  const brand = await loadBrand(getDb());
  if (!form || form.status === "draft") return notFoundPage(c, { locale, brand, embed });
  const view = { form, locale, brand, embed };
  if (form.status === "closed") return closedPage(c, view, 200);
  return formPage(c, view);
});

pages.post("/public/forms/:slug", async (c) => {
  const embed = c.req.query("embed") === "1";
  const form = await loadForm(c.req.param("slug"));
  const locale = negotiateLocale(c, form?.locale);
  const brand = await loadBrand(getDb());
  if (!form || form.status === "draft") return notFoundPage(c, { locale, brand, embed });
  const view = { form, locale, brand, embed };

  const guard = await publicIntakeGuard(c, {
    name: "form-submit",
    limit: SUBMIT_LIMIT,
    windowSeconds: SUBMIT_WINDOW_SECONDS,
    locale,
    brand,
  });
  if (!guard.ok) return guard.response;
  if (form.status === "closed") return closedPage(c, view, 409);

  const fields = publicDescriptors(form.fields, form.contactMapping);
  const { values, errors, submitted } = parsePublicFields(fields, guard.body, locale);
  if (form.captcha) {
    const captcha = await verifySolution(getDb(), guard.body[CAPTCHA_FIELD]);
    if (!captcha.ok) errors[CAPTCHA_FIELD] = captchaErrorMessage(locale, captcha.reason);
  }
  if (Object.keys(errors).length > 0) return formPage(c, view, { values: submitted, errors }, 422);

  const result = await recordSubmission(getDb(), form.id, answersFrom(form.fields, values), locale);
  if (!result.ok) return closedPage(c, view, 409);
  logger.info(
    { requestId: c.get("requestId"), formId: form.id, submissionId: result.submissionId },
    "form submitted",
  );
  // Post/redirect/get: reloading the thank-you page doesn't send the answers again.
  return c.redirect(localizedPath(formPath(form.slug, embed, "/sent"), locale), 303);
});

pages.get("/public/forms/:slug/sent", async (c) => {
  const embed = c.req.query("embed") === "1";
  const form = await loadForm(c.req.param("slug"));
  const locale = negotiateLocale(c, form?.locale);
  const brand = await loadBrand(getDb());
  if (!form || form.status === "draft") return notFoundPage(c, { locale, brand, embed });
  const t = publicT(locale);
  const view = { form, locale, brand, embed };
  return message(c, view, {
    title: t("successTitle"),
    text: form.successMessage || t("successMessage"),
    tone: "success",
    link:
      form.status === "published"
        ? { href: localizedPath(formPath(form.slug, embed), locale), label: TEXTS[locale].sendAnother }
        : undefined,
  });
});

export default pages;
