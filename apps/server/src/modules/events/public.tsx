import { Hono, type Context } from "hono";
import { raw } from "hono/html";
import { isLocale, type Locale } from "@crm/shared/locales";
import type { RegistrationState } from "@crm/shared/api/events";
import type { AppEnv } from "../../http/env";
import { rateLimit } from "../../http/rate-limit";
import { getDb } from "../../db/client";
import { getSettings } from "../../core/settings";
import { sanitizeRichText } from "../../core/sanitize";
import { loadBrand, type Brand } from "../../public/brand";
import { PublicLayout } from "../../public/layout";
import { localizedPath, negotiateLocale, publicT } from "../../public/i18n";
import {
  FormErrorSummary,
  HoneypotField,
  parsePublicFields,
  PrivacyNotice,
  PublicFields,
  RequiredHint,
  type PublicFieldDescriptor,
  type PublicFieldValues,
} from "../../public/fields";
import { CAPTCHA_FIELD, CAPTCHA_SCRIPT, issueChallenge, verifySolution } from "../../public/captcha";
import { CaptchaField, captchaErrorMessage } from "../../public/captcha-field";
import { publicIntakeGuard, renderMessage, type IntakeBody } from "../../public/intake";
import { formatLocation, formatWhen, STATUS_LABELS } from "./format";
import { buildIcs } from "./ics";
import type { EventRow } from "./model";
import { freePlaces } from "./model";
import { eventT, type EventPageKey, type EventT } from "./public-i18n";
import {
  checkConfirmation,
  confirmPublic,
  findByManageToken,
  findPublicEvent,
  listPublicEvents,
  manageRegistration,
  publicState,
  registerPublic,
  type ManageView,
} from "./public-service";
import {
  answersFromPublic,
  publicQuestionFields,
  publicValuesFromAnswers,
  type QuestionRow,
} from "./questions";
import { loadQuestions, loadSessions } from "./service";

/**
 * Public pages of the events module, mounted under /public:
 *
 * - `GET /public/events`: published, listed, upcoming events (when the
 *   `publicEventsPage` setting is on).
 * - `GET /public/events/:slug` with the registration form (or why it is not
 *   available), `GET /public/events/:slug/ics`, `POST …/register`.
 * - `GET|POST /public/events/confirm?token=`: double opt-in. GET only shows
 *   a button, so link scanners confirm nothing.
 * - `GET|POST /public/events/manage?token=`: the registrant's own page.
 *
 * Pages use the event's language unless `?lang=` or the browser asks for
 * another, and never say whether an address is known or registered.
 */
const pages = new Hono<AppEnv>();

const REGISTER_LIMIT = { name: "event-registration", limit: 10, windowSeconds: 600 };
const MANAGE_LIMIT = { name: "event-manage", limit: 30, windowSeconds: 600 };

const STATE_TEXT: Record<Exclude<RegistrationState, "open">, EventPageKey> = {
  draft: "stateDraft",
  cancelled: "stateCancelled",
  past: "statePast",
  closed: "stateClosed",
  deadline_passed: "stateDeadline",
  full: "stateFull",
};

const eventLocale = (event: EventRow): Locale => (isLocale(event.locale) ? event.locale : "en");

/** The built-in fields, then the event's questions, then consent. */
function formFields(t: EventT, questions: readonly QuestionRow[]): PublicFieldDescriptor[] {
  return [
    {
      name: "first_name",
      type: "text",
      label: t("firstName"),
      required: true,
      maxLength: 200,
      autocomplete: "given-name",
    },
    {
      name: "last_name",
      type: "text",
      label: t("lastName"),
      required: true,
      maxLength: 200,
      autocomplete: "family-name",
    },
    { name: "email", type: "email", label: t("email"), required: true },
    ...publicQuestionFields(questions),
    { name: "consent", type: "consent", label: t("consent"), required: true },
  ];
}

const httpsOnly = (url: string | null) => (url && /^https:\/\//i.test(url) ? url : null);

function EventFacts(props: { event: EventRow; locale: Locale; t: EventT }) {
  const { event, locale, t } = props;
  const where = formatLocation(event);
  return (
    <div class="meta">
      <p>
        <strong>{t("when")}:</strong> {formatWhen(event, locale)}
      </p>
      {where ? (
        <p>
          <strong>{t("where")}:</strong> {where}
        </p>
      ) : null}
      {event.isOnline ? <p>{t("onlineNote")}</p> : null}
    </div>
  );
}

type FormState = { values?: PublicFieldValues; errors?: Record<string, string> };

async function eventPage(
  c: Context<AppEnv>,
  event: EventRow,
  locale: Locale,
  form: FormState = {},
  status: 200 | 409 | 422 = 200,
) {
  const db = getDb();
  const t = eventT(locale);
  const brand = await loadBrand(db);
  const [questions, sessions, { taken, state }] = await Promise.all([
    loadQuestions(db, event.id),
    loadSessions(db, event.id),
    publicState(db, event),
  ]);
  const fields = formFields(t, questions);
  const path = `/public/events/${encodeURIComponent(event.slug)}`;
  const free = freePlaces(event, taken);
  const cover = httpsOnly(event.coverImageUrl);
  const description = event.description ? sanitizeRichText(event.description) : "";
  c.header("cache-control", "no-store");
  return c.html(
    <PublicLayout
      locale={locale}
      title={event.title}
      description={event.summary ?? undefined}
      brand={brand}
      scripts={state === "open" ? [CAPTCHA_SCRIPT] : []}
      languagePath={path}
    >
      <article>
        {cover ? <img class="cover" src={cover} alt="" /> : null}
        <h1>
          {event.title}{" "}
          {event.status === "cancelled" ? <span class="badge">{t("cancelledBadge")}</span> : null}
        </h1>
        <EventFacts event={event} locale={locale} t={t} />
        <p>
          <a href={`${path}/ics`} download={`${event.slug}.ics`}>
            {t("addToCalendar")}
          </a>
        </p>
        {event.summary ? <p>{event.summary}</p> : null}
        {description ? <div class="description">{raw(description)}</div> : null}
        {sessions.length > 0 ? (
          <section aria-labelledby="programme">
            <h2 id="programme">{t("programme")}</h2>
            <ul class="list">
              {sessions.map((session) => (
                <li class="card">
                  <h3>{session.title}</h3>
                  <p class="muted">
                    {formatWhen(
                      { startAt: session.startAt, endAt: session.endAt, timeZone: event.timeZone },
                      locale,
                    )}
                    {session.location ? ` · ${session.location}` : ""}
                  </p>
                  {session.speakers ? <p>{t("speakers", { names: session.speakers })}</p> : null}
                  {session.description ? <p>{session.description}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </article>
      <section class="card" aria-labelledby="register">
        <h2 id="register">{t("registerTitle")}</h2>
        {state !== "open" ? (
          <p role="status">{t(STATE_TEXT[state])}</p>
        ) : (
          <>
            {event.capacity !== null ? (
              <p class="muted">
                {free <= 0
                  ? t("waitlistOnly")
                  : free === 1
                    ? t("placeLeft")
                    : t("placesLeft", { count: free })}
              </p>
            ) : null}
            <FormErrorSummary locale={locale} errors={form.errors ?? {}} fields={fields} />
            <form method="post" action={localizedPath(`${path}/register`, locale)} data-captcha novalidate>
              <RequiredHint locale={locale} />
              <PublicFields fields={fields} locale={locale} values={form.values} errors={form.errors} />
              <HoneypotField locale={locale} />
              <CaptchaField
                challenge={issueChallenge()}
                locale={locale}
                error={form.errors?.[CAPTCHA_FIELD]}
              />
              {event.requireConfirmation ? <p class="hint">{t("confirmHint")}</p> : null}
              <PrivacyNotice locale={locale} brand={brand} text={t("registerPrivacy")} />
              <button type="submit">{t("registerButton")}</button>
            </form>
          </>
        )}
      </section>
    </PublicLayout>,
    status,
  );
}

function notFoundPage(c: Context<AppEnv>, locale?: Locale) {
  return renderMessage(c, {
    title: "notFoundTitle",
    message: "notFound",
    tone: "error",
    status: 404,
    locale,
  });
}

// ── List ──────────────────────────────────────────────────────────────────

pages.get("/public/events", async (c) => {
  const db = getDb();
  const settings = await getSettings(db);
  const locale = negotiateLocale(c, settings.defaultLocale);
  if (!settings.publicEventsPage) return notFoundPage(c, locale);
  const t = eventT(locale);
  const brand = await loadBrand(db);
  const list = await listPublicEvents(db);
  return c.html(
    <PublicLayout locale={locale} title={t("eventsTitle")} brand={brand} languagePath="/public/events">
      <h1>{t("eventsTitle")}</h1>
      <p class="muted">{t("eventsIntro", { org: brand.organizationName })}</p>
      {list.length === 0 ? (
        <p>{t("noEvents")}</p>
      ) : (
        <ul class="list">
          {list.map((event) => (
            <li>
              <a
                class="card"
                href={localizedPath(`/public/events/${encodeURIComponent(event.slug)}`, locale)}
              >
                <h2>{event.title}</h2>
                <p class="muted">
                  {formatWhen(event, locale)}
                  {formatLocation(event)
                    ? ` · ${formatLocation(event)}`
                    : event.isOnline
                      ? ` · ${t("online")}`
                      : ""}
                </p>
                {event.summary ? <p>{event.summary}</p> : null}
              </a>
            </li>
          ))}
        </ul>
      )}
    </PublicLayout>,
  );
});

// ── Confirmation (before :slug, whose paths it would match) ──────────────

pages.use("/public/events/confirm", rateLimit("public:event-confirm", 60, 600));
pages.use("/public/events/manage", rateLimit("public:event-manage-view", 120, 600));

async function tokenPageContext(c: Context<AppEnv>, fallback?: string | null) {
  const locale = negotiateLocale(c, fallback);
  c.header("cache-control", "no-store");
  return { locale, t: eventT(locale), brand: await loadBrand(getDb()) };
}

function invalidLink(c: Context<AppEnv>, locale: Locale, brand: Brand) {
  return renderMessage(c, {
    title: "linkInvalidTitle",
    message: "linkInvalid",
    tone: "error",
    status: 410,
    locale,
    brand,
  });
}

pages.get("/public/events/confirm", async (c) => {
  const token = c.req.query("token") ?? "";
  const check = await checkConfirmation(getDb(), token);
  const { locale, t, brand } = await tokenPageContext(
    c,
    check.kind === "invalid" ? null : check.event.locale,
  );
  if (check.kind === "invalid") return invalidLink(c, locale, brand);
  if (check.kind !== "ready") {
    return renderMessage(c, {
      title: { text: t("closedTitle") },
      message: { text: t("closedText") },
      locale,
      brand,
    });
  }
  const event = check.event;
  return c.html(
    <PublicLayout locale={locale} title={t("confirmTitle")} brand={brand}>
      <section class="card">
        <h1>{t("confirmTitle")}</h1>
        <p>{t("confirmIntro", { title: event.title })}</p>
        <EventFacts event={event} locale={locale} t={t} />
        <form method="post" action={localizedPath("/public/events/confirm", locale)}>
          <input type="hidden" name="token" value={token} />
          <HoneypotField locale={locale} />
          <button type="submit">{t("confirmButton")}</button>
        </form>
      </section>
    </PublicLayout>,
  );
});

pages.post("/public/events/confirm", async (c) => {
  const brand = await loadBrand(getDb());
  const guard = await publicIntakeGuard(c, { ...MANAGE_LIMIT, brand });
  if (!guard.ok) return guard.response;
  const token = typeof guard.body.token === "string" ? guard.body.token : "";
  const result = await confirmPublic(getDb(), token);
  const { locale, t } = await tokenPageContext(c, result.kind === "invalid" ? null : result.event.locale);
  if (result.kind === "invalid") return invalidLink(c, locale, brand);
  const title = result.event.title;
  const back = {
    href: localizedPath(`/public/events/${encodeURIComponent(result.event.slug)}`, locale),
    label: t("backToEvent"),
  };
  switch (result.kind) {
    case "closed":
      return renderMessage(c, {
        title: { text: t("closedTitle") },
        message: { text: t("closedText") },
        locale,
        brand,
      });
    case "full":
      return renderMessage(c, {
        title: { text: t("fullTitle") },
        message: { text: t("fullText", { title }) },
        locale,
        brand,
        link: back,
      });
    case "confirmed":
      return renderMessage(c, {
        title: { text: t(result.status === "registered" ? "confirmedTitle" : "waitlistedTitle") },
        message: { text: t(result.status === "registered" ? "confirmedText" : "waitlistedText", { title }) },
        tone: "success",
        locale,
        brand,
        link: back,
      });
  }
});

// ── The registrant's page ────────────────────────────────────────────────

function managePage(
  c: Context<AppEnv>,
  token: string,
  view: ManageView,
  questions: readonly QuestionRow[],
  ctx: { locale: Locale; t: EventT; brand: Brand },
  form: FormState = {},
  status: 200 | 409 | 422 = 200,
) {
  const { locale, t, brand } = ctx;
  const { event, registration } = view;
  const fields = publicQuestionFields(questions);
  const values =
    form.values ?? publicValuesFromAnswers(questions, registration.answers as Record<string, never>);
  const action = localizedPath("/public/events/manage", locale);
  const invited = registration.status === "pending" && registration.invitedAt !== null;
  const hidden = (
    <>
      <input type="hidden" name="token" value={token} />
      <HoneypotField locale={locale} />
    </>
  );
  return c.html(
    <PublicLayout locale={locale} title={t("manageTitle")} brand={brand}>
      <section class="card">
        <h1>{invited ? t("invitedTitle") : t("manageTitle")}</h1>
        <p>
          <strong>{event.title}</strong>
        </p>
        <EventFacts event={event} locale={locale} t={t} />
        {invited ? (
          <p>{t("invitedText", { title: event.title })}</p>
        ) : (
          <p>
            <strong>{t("status")}:</strong> {STATUS_LABELS[locale][registration.status]}
          </p>
        )}
        {registration.status === "pending" && !invited ? <p>{t("pendingText")}</p> : null}
        {!view.canEdit && !view.canAnswer && registration.status !== "pending" ? (
          <p role="status">
            {event.status === "cancelled" || event.status === "completed" ? t("eventOver") : t("lockedText")}
          </p>
        ) : null}
      </section>
      {view.canAnswer ? (
        <section class="card">
          <FormErrorSummary locale={locale} errors={form.errors ?? {}} fields={fields} />
          <form method="post" action={action} novalidate>
            {hidden}
            {fields.length > 0 ? (
              <>
                <h2>{t("answers")}</h2>
                <PublicFields fields={fields} locale={locale} values={values} errors={form.errors} />
              </>
            ) : null}
            <p>
              <button type="submit" name="action" value="accept" disabled={!view.canAccept}>
                {t("accept")}
              </button>{" "}
              <button type="submit" name="action" value="maybe" class="secondary" formnovalidate>
                {t("maybe")}
              </button>{" "}
              <button type="submit" name="action" value="decline" class="secondary" formnovalidate>
                {t("decline")}
              </button>
            </p>
            {!view.canAccept ? <p class="hint">{t("stateFull")}</p> : null}
          </form>
        </section>
      ) : null}
      {view.canEdit && fields.length > 0 ? (
        <section class="card">
          <h2>{t("answers")}</h2>
          <FormErrorSummary locale={locale} errors={form.errors ?? {}} fields={fields} />
          <form method="post" action={action} novalidate>
            {hidden}
            <input type="hidden" name="action" value="answers" />
            <RequiredHint locale={locale} />
            <PublicFields fields={fields} locale={locale} values={values} errors={form.errors} />
            <button type="submit">{t("saveAnswers")}</button>
          </form>
        </section>
      ) : null}
      {view.canEdit ? (
        <section class="card">
          <h2>{t("cancelTitle")}</h2>
          <p>{t("cancelText")}</p>
          <form method="post" action={action}>
            {hidden}
            <input type="hidden" name="action" value="cancel" />
            <div class="field">
              <label class="choice" for="cancel-confirm">
                <input type="checkbox" id="cancel-confirm" name="confirm" value="yes" required />
                <span>{t("cancelConfirm")}</span>
              </label>
              {form.errors?.confirm ? <p class="error">{form.errors.confirm}</p> : null}
            </div>
            <button type="submit" class="secondary">
              {t("cancelButton")}
            </button>
          </form>
        </section>
      ) : null}
    </PublicLayout>,
    status,
  );
}

pages.get("/public/events/manage", async (c) => {
  const token = c.req.query("token") ?? "";
  const db = getDb();
  const view = await findByManageToken(db, token);
  const ctx = await tokenPageContext(c, view ? registrationLocale(view) : null);
  if (!view) return invalidLink(c, ctx.locale, ctx.brand);
  return managePage(c, token, view, await loadQuestions(db, view.event.id), ctx);
});

function registrationLocale(view: ManageView): string {
  return view.registration.locale || view.event.locale;
}

const field = (body: IntakeBody, name: string) =>
  typeof body[name] === "string" ? (body[name] as string) : "";

pages.post("/public/events/manage", async (c) => {
  const db = getDb();
  const brand = await loadBrand(db);
  const guard = await publicIntakeGuard(c, { ...MANAGE_LIMIT, brand });
  if (!guard.ok) return guard.response;
  const token = field(guard.body, "token");
  const view = await findByManageToken(db, token);
  const ctx = await tokenPageContext(c, view ? registrationLocale(view) : null);
  const { locale, t } = ctx;
  if (!view) return invalidLink(c, locale, brand);
  const questions = await loadQuestions(db, view.event.id);
  const action = field(guard.body, "action");
  const title = view.event.title;

  if (action === "cancel" && field(guard.body, "confirm") !== "yes") {
    return managePage(
      c,
      token,
      view,
      questions,
      ctx,
      { errors: { confirm: publicT(locale)("errorConsent") } },
      422,
    );
  }
  let outcome;
  if (action === "answers" || action === "accept") {
    const parsed = parsePublicFields(publicQuestionFields(questions), guard.body, locale);
    if (Object.keys(parsed.errors).length > 0) {
      return managePage(
        c,
        token,
        view,
        questions,
        ctx,
        { values: parsed.submitted, errors: parsed.errors },
        422,
      );
    }
    const answers = answersFromPublic(questions, parsed.values, { clearEmpty: true });
    outcome = await manageRegistration(db, token, { kind: action, answers });
  } else if (action === "cancel" || action === "decline" || action === "maybe") {
    outcome = await manageRegistration(db, token, { kind: action });
  } else {
    return managePage(c, token, view, questions, ctx, {}, 422);
  }
  const back = {
    href: localizedPath(`/public/events/manage?token=${encodeURIComponent(token)}`, locale),
    label: t("manageTitle"),
  };
  switch (outcome.kind) {
    case "invalid":
      return invalidLink(c, locale, brand);
    case "locked":
      return managePage(c, token, outcome.view, questions, ctx, {}, 409);
    case "saved":
      return renderMessage(c, {
        title: { text: t("savedTitle") },
        message: { text: t("savedText") },
        tone: "success",
        locale,
        brand,
        link: back,
      });
    case "cancelled":
      return renderMessage(c, {
        title: { text: t("cancelledTitle") },
        message: { text: t("cancelledText", { title }) },
        tone: "success",
        locale,
        brand,
      });
    case "accepted":
      return renderMessage(c, {
        title: { text: t(outcome.status === "registered" ? "confirmedTitle" : "waitlistedTitle") },
        message: {
          text: outcome.status === "registered" ? t("acceptedText") : t("waitlistedText", { title }),
        },
        tone: "success",
        locale,
        brand,
        link: back,
      });
    case "full":
      return renderMessage(c, {
        title: { text: t("fullTitle") },
        message: { text: t("fullText", { title }) },
        locale,
        brand,
        link: back,
      });
    case "declined":
      return renderMessage(c, {
        title: { text: t("declinedTitle") },
        message: { text: t("declinedText", { title }) },
        tone: "success",
        locale,
        brand,
      });
    case "maybe":
      return renderMessage(c, {
        title: { text: t("maybeTitle") },
        message: { text: t("maybeText") },
        tone: "success",
        locale,
        brand,
        link: back,
      });
  }
});

// ── An event ──────────────────────────────────────────────────────────────

pages.get("/public/events/:slug/ics", async (c) => {
  const db = getDb();
  const event = await findPublicEvent(db, c.req.param("slug"));
  if (!event) return notFoundPage(c);
  const brand = await loadBrand(db);
  const ics = buildIcs(event, { organizationName: brand.organizationName });
  return c.body(ics, 200, {
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": `attachment; filename="${event.slug}.ics"`,
    "cache-control": "no-cache",
  });
});

pages.get("/public/events/:slug", async (c) => {
  const event = await findPublicEvent(getDb(), c.req.param("slug"));
  if (!event) return notFoundPage(c);
  return eventPage(c, event, negotiateLocale(c, eventLocale(event)));
});

pages.post("/public/events/:slug/register", async (c) => {
  const db = getDb();
  const event = await findPublicEvent(db, c.req.param("slug"));
  if (!event) return notFoundPage(c);
  const locale = negotiateLocale(c, eventLocale(event));
  const t = eventT(locale);
  const brand = await loadBrand(db);
  const guard = await publicIntakeGuard(c, { ...REGISTER_LIMIT, locale, brand });
  if (!guard.ok) return guard.response;
  const questions = await loadQuestions(db, event.id);
  const { values, errors, submitted } = parsePublicFields(formFields(t, questions), guard.body, locale);
  const captcha = await verifySolution(db, guard.body[CAPTCHA_FIELD]);
  if (!captcha.ok) errors[CAPTCHA_FIELD] = captchaErrorMessage(locale, captcha.reason);
  if (Object.keys(errors).length > 0) return eventPage(c, event, locale, { values: submitted, errors }, 422);
  const result = await registerPublic(db, event.id, {
    firstName: String(values.first_name ?? ""),
    lastName: String(values.last_name ?? ""),
    email: String(values.email ?? ""),
    answers: answersFromPublic(questions, values),
    locale,
  });
  if (result.kind === "unavailable") return eventPage(c, event, locale, {}, 409);
  return renderMessage(c, {
    title: { text: t("thanksTitle") },
    message: { text: t(result.requireConfirmation ? "thanksConfirm" : "thanksDirect") },
    tone: "success",
    locale,
    brand,
    link: {
      href: localizedPath(`/public/events/${encodeURIComponent(event.slug)}`, locale),
      label: t("backToEvent"),
    },
  });
});

export default pages;
