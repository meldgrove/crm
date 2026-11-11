# Public pages

The public site is everything people outside your organization see without
signing in: event pages and registration, forms, and the pages behind links
in emails (confirming a registration, unsubscribing). It lives under
`/public/…` on `PUBLIC_URL` (or `APP_URL` when `PUBLIC_URL` is not set).

Public pages are plain HTML forms. They work on any device and without
JavaScript, except that forms with the security check need JavaScript to be
sent (see below). They set no cookies, run no analytics, and load nothing
from other services.

## Languages

Public pages are available in English and German. The language of a page is
chosen in this order:

1. the `lang` parameter of the link, e.g. `…/public/forms/feedback?lang=de`;
2. the visitor's browser languages (the `Accept-Language` header);
3. the language set on the event or form. The list of events uses the
   organization's default language (Administration → Settings); other pages,
   such as the unsubscribe page, use `DEFAULT_LOCALE`.

Pages show links to switch the language in the footer. After a visitor sends a
form, the answer page keeps their language.

The texts that come with the CRM (buttons, error messages, notices) are
translated. Texts you write yourself, such as an event description or the
questions of a form, appear exactly as written. Write them in the language of
the event or form, and send links with `?lang=` when you invite people in a
specific language.

## Branding

Administrators set the branding in **Administration → Settings**:

| Setting            | Where it appears                                                    |
| ------------------ | ------------------------------------------------------------------- |
| Organization name  | Page header (without a logo), page titles and footer                |
| Brand color        | Buttons and links. Button text turns black or white for readability |
| Logo URL           | Page header, instead of the name                                    |
| Privacy policy URL | Footer of every page, and the privacy notice below forms            |

Use an `https://` address on your own website for the logo: visitors' browsers
load it from there. Only `http://` and `https://` addresses are used for the
logo and the privacy policy. Pages follow the visitor's light or dark mode.

## Abuse protection

Public forms are open to everyone, including scripts that send spam. Several
layers keep that in check, and none of them depends on an outside service:

- **Rate limits.** Each form counts submissions per visitor (by IP address)
  within a time window. Too many in a row show "Too many requests" until the
  window ends. The counters are kept in the database and shared by all server
  processes.
- **Honeypot.** Every form has a hidden field that people never see. Simple
  bots fill it, and such submissions are refused.
- **Security check.** Forms can ask the browser to solve a small
  computational puzzle before sending (a "proof of work"). It starts when the
  page opens, usually takes well under a second, and needs no clicking on
  pictures. The send button is disabled while it runs and a status line says
  what is happening, also for screen readers. Each puzzle can be used once and
  expires after 10 minutes; the page fetches a new one automatically when a
  visitor takes longer. Visitors without JavaScript see a notice that the form
  needs it.
- **Size limit.** A form submission may be at most 256 KB.

The security check is friction for bulk senders, not proof that a person sent
the form: a determined sender can still solve puzzles, just more slowly. Rate
limits and the honeypot apply in any case.

Error pages are neutral. They never say whether an email address is already
known or whether a person is registered: such answers are sent by email to
the address entered.

### Settings

These environment variables affect public pages (all variables:
[Configuration](configuration.md)):

| Environment variable        | Purpose                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                | Separate address for public pages, e.g. `https://forms.example.org`. Defaults to `APP_URL`.                                                                                                                                                                                     |
| `TRUST_PROXY`               | Set to `true` behind a reverse proxy that sets `X-Forwarded-For` (replacing any value the client sent). Without it, every visitor appears with the proxy's address and all of them share one rate-limit counter.                                                                |
| `PUBLIC_CAPTCHA_DIFFICULTY` | Work of the security check: the largest number a browser may have to try (it tries half on average). Default `250000`, well under a second on a current phone. Raise it when spam gets through; lower it if visitors with old devices wait too long. Allowed: 1000 to 50000000. |
| `DEFAULT_LOCALE`            | Language of public pages when neither the link, the browser nor the event or form decides.                                                                                                                                                                                      |

## Privacy

- Public pages set no cookies and load no third-party scripts, fonts or
  trackers. The only external resource is the logo, if you set one.
- The security check runs entirely in the visitor's browser and on your
  server. No data goes to a captcha provider.
- IP addresses are not stored with submissions. Rate limiting keeps a keyed
  hash of the address in short-lived counters, which are deleted within an
  hour after their time window ends. Used security-check puzzles are kept
  only until they expire.
- Forms show a short privacy notice that links to your privacy policy when
  its address is set in **Administration → Settings**. Make sure the policy covers the
  events and forms you publish.
- Answers are stored as entered. Submitting a form with an email address that
  belongs to an existing contact links the submission to that contact but
  never changes the contact, because the sender has not proven that the
  address is theirs.

## For developers

Pages are built with hono/jsx from the pieces in `apps/server/src/public/`:

- `i18n.ts`: `negotiateLocale(c, fallback)`, `publicT(locale)` with the shared
  catalog (English and German), `localizedPath(path, locale)` for form actions
  and links.
- `brand.ts`: `loadBrand(db)` for `PublicLayout`; `layout.tsx`: `PublicLayout`
  (pass `languagePath` for the language links) and `MessagePage`.
- `fields.tsx`: `PublicFields`/`PublicField` render field descriptors with
  labels, hints, `aria-describedby`, inline errors and the values entered;
  `parsePublicFields(fields, body, locale)` validates them. Also
  `FormErrorSummary`, `RequiredHint`, `PrivacyNotice`, `HoneypotField`.
- `captcha.ts`: `issueChallenge()` and `verifySolution(db, body[CAPTCHA_FIELD])`;
  `captcha-field.tsx`: `<CaptchaField challenge locale />` inside
  `<form data-captcha>`, with `scripts={[CAPTCHA_SCRIPT]}` on the layout.
- `intake.ts`: `publicIntakeGuard(c, { name, limit, windowSeconds })` (rate
  limit and honeypot; returns the parsed body or a ready error page) and
  `renderMessage(c, { title, message, … })`.

`src/public/intake.int.test.tsx` contains a complete example form.
