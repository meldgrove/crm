import type { Child } from "hono/jsx";
import { raw } from "hono/html";
import { LOCALES, type Locale } from "@crm/shared/locales";
import { LANGUAGE_NAMES, localizedPath, publicT } from "./i18n";

export type Brand = {
  organizationName: string;
  brandColor: string;
  logoUrl: string;
  privacyPolicyUrl: string;
};

const DEFAULT_COLOR = "#2563eb";

/** Black or white, whichever reads better on the brand colour (WCAG relative luminance). */
function contrastColor(hex: string): string {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  // Contrast with white: 1.05 / (L + 0.05); with black: (L + 0.05) / 0.05.
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05 ? "#ffffff" : "#111111";
}

/**
 * The HTML document of every public page. Pages render their content inside
 * `<main>`; forms post back to the server and work without JavaScript.
 */
export function PublicLayout(props: {
  locale: Locale;
  title: string;
  description?: string;
  brand: Brand;
  children: Child;
  /** Extra scripts from /public/assets, e.g. the captcha solver. */
  scripts?: string[];
  /** The current page's path: shows links to the page in the other languages. */
  languagePath?: string;
}) {
  const { brand } = props;
  const t = publicT(props.locale);
  const color = /^#[0-9a-fA-F]{6}$/.test(brand.brandColor) ? brand.brandColor : DEFAULT_COLOR;
  return (
    <>
      {raw("<!doctype html>")}
      <html lang={props.locale}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="light dark" />
          <title>{`${props.title} · ${brand.organizationName}`}</title>
          {props.description ? <meta name="description" content={props.description} /> : null}
          <meta property="og:title" content={props.title} />
          {props.description ? <meta property="og:description" content={props.description} /> : null}
          <link rel="stylesheet" href="/public/assets/public.css" />
          <style>{`:root{--brand:${color};--brand-contrast:${contrastColor(color)}}`}</style>
          {(props.scripts ?? []).map((src) => (
            <script src={`/public/assets/${src}`} defer />
          ))}
        </head>
        <body>
          <header class="site-header">
            <div class="container">
              {brand.logoUrl ? (
                <img class="logo" src={brand.logoUrl} alt={brand.organizationName} />
              ) : (
                <span class="org-name">{brand.organizationName}</span>
              )}
            </div>
          </header>
          <main class="container">{props.children}</main>
          <footer class="site-footer">
            <div class="container">
              <span>{brand.organizationName}</span>
              {props.languagePath ? (
                <nav class="languages" aria-label={t("language")}>
                  {LOCALES.map((locale) =>
                    locale === props.locale ? (
                      <span aria-current="true" lang={locale}>
                        {LANGUAGE_NAMES[locale]}
                      </span>
                    ) : (
                      <a href={localizedPath(props.languagePath!, locale)} lang={locale} hreflang={locale}>
                        {LANGUAGE_NAMES[locale]}
                      </a>
                    ),
                  )}
                </nav>
              ) : null}
              {brand.privacyPolicyUrl ? <a href={brand.privacyPolicyUrl}>{t("privacyPolicy")}</a> : null}
            </div>
          </footer>
        </body>
      </html>
    </>
  );
}

/** A short message page (confirmation done, link expired, …). */
export function MessagePage(props: {
  locale: Locale;
  brand: Brand;
  title: string;
  message: string;
  tone?: "success" | "error" | "info";
  /** An optional link below the message, e.g. back to the form. */
  link?: { href: string; label: string };
}) {
  return (
    <PublicLayout locale={props.locale} title={props.title} brand={props.brand}>
      <section class={`card message ${props.tone ?? "info"}`}>
        <h1>{props.title}</h1>
        <p>{props.message}</p>
        {props.link ? (
          <p>
            <a href={props.link.href}>{props.link.label}</a>
          </p>
        ) : null}
      </section>
    </PublicLayout>
  );
}
