import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../http/env";
import { requestId } from "../http/middleware";
import { getDb } from "../db/client";
import { settings } from "../db/schema";
import { resetDatabase } from "../test/helpers";
import { publicSite } from "./index";
import { PublicLayout } from "./layout";
import { loadBrand } from "./brand";
import { localizedPath, negotiateLocale, publicT } from "./i18n";
import { CAPTCHA_FIELD, CAPTCHA_SCRIPT, issueChallenge, verifySolution } from "./captcha";
import { CaptchaField, captchaErrorMessage } from "./captcha-field";
import {
  FormErrorSummary,
  HoneypotField,
  parsePublicFields,
  PrivacyNotice,
  PublicFields,
  RequiredHint,
  type PublicFieldDescriptor,
  type PublicFieldValues,
} from "./fields";
import { HONEYPOT_FIELD, publicIntakeGuard, renderMessage } from "./intake";

/** Finds the number for a challenge token, as the browser script does. */
function solve(token: string): string {
  const [salt, challenge, max] = token.split(".");
  for (let number = 0; number <= Number(max); number++) {
    if (createHash("sha256").update(`${salt}${number}`).digest("hex") === challenge)
      return `${token}.${number}`;
  }
  throw new Error("no solution");
}

const FIELDS: PublicFieldDescriptor[] = [
  { name: "name", type: "text", label: "Name", required: true, description: "As on your badge" },
  { name: "email", type: "email", label: "Email", required: true },
  {
    name: "topic",
    type: "radio",
    label: "Topic",
    required: true,
    options: [
      { value: "garden", label: "Community garden" },
      { value: "repair", label: "Repair café" },
    ],
  },
  { name: "consent", type: "consent", label: "I agree to be contacted", required: true },
];

const PATH = "/public/test-form";

/** A tiny public form built from the shared pieces, like events and forms will. */
function testApp() {
  const app = new Hono<AppEnv>();
  app.use("*", requestId);
  app.route("/", publicSite());

  const page = async (
    c: Context<AppEnv>,
    state: { values?: PublicFieldValues; errors?: Record<string, string> } = {},
    status: 200 | 422 = 200,
  ) => {
    const locale = negotiateLocale(c, "en");
    const brand = await loadBrand(getDb());
    const t = publicT(locale);
    return c.html(
      <PublicLayout
        locale={locale}
        title="Test form"
        brand={brand}
        scripts={[CAPTCHA_SCRIPT]}
        languagePath={PATH}
      >
        <h1>Test form</h1>
        <FormErrorSummary locale={locale} errors={state.errors ?? {}} fields={FIELDS} />
        <form method="post" action={localizedPath(PATH, locale)} data-captcha novalidate>
          <RequiredHint locale={locale} />
          <PublicFields fields={FIELDS} locale={locale} values={state.values} errors={state.errors} />
          <HoneypotField locale={locale} />
          <CaptchaField challenge={issueChallenge({ difficulty: 2000 })} locale={locale} />
          <PrivacyNotice locale={locale} brand={brand} />
          <button type="submit">{t("submit")}</button>
        </form>
      </PublicLayout>,
      status,
    );
  };

  app.get(PATH, (c) => page(c));
  app.post(PATH, async (c) => {
    const locale = negotiateLocale(c, "en");
    const guard = await publicIntakeGuard(c, { name: "test-form", limit: 3, windowSeconds: 60, locale });
    if (!guard.ok) return guard.response;
    const { values, errors, submitted } = parsePublicFields(FIELDS, guard.body, locale);
    const captcha = await verifySolution(getDb(), guard.body[CAPTCHA_FIELD]);
    if (!captcha.ok) errors[CAPTCHA_FIELD] = captchaErrorMessage(locale, captcha.reason);
    if (Object.keys(errors).length > 0) return page(c, { values: submitted, errors }, 422);
    return renderMessage(c, {
      title: "successTitle",
      message: { text: `Thanks, ${String(values.name)}` },
      tone: "success",
      locale,
    });
  });
  return app;
}

function challengeOf(html: string): string {
  const match = /data-challenge="([^"]+)"/.exec(html);
  if (!match) throw new Error("no challenge in page");
  return match[1]!;
}

const valid = { name: "Ada Example", email: "ada@example.org", topic: "repair", consent: "yes" };

async function post(app: Hono<AppEnv>, fields: Record<string, string>, path = PATH) {
  const response = await app.request(path, { method: "POST", body: new URLSearchParams(fields) });
  return { status: response.status, html: await response.text(), headers: response.headers };
}

describe("public form building blocks", () => {
  beforeEach(resetDatabase);

  it("renders accessible fields, the honeypot, the captcha and branding in the negotiated language", async () => {
    await getDb()
      .insert(settings)
      .values([
        { key: "organizationName", value: "Example Neighbourhood Association" },
        { key: "privacyPolicyUrl", value: "https://example.org/privacy" },
        { key: "brandColor", value: "#fde047" },
      ]);
    const app = testApp();
    const english = await app.request(PATH);
    const html = await english.text();
    expect(english.status).toBe(200);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("Example Neighbourhood Association");
    expect(html).toContain('<label for="f-name">Name');
    expect(html).toMatch(/<input[^>]*id="f-name"[^>]*aria-describedby="f-name-hint"/);
    expect(html).toMatch(/<fieldset[^>]*>\s*<legend>Topic/);
    expect(html).toContain(`name="${HONEYPOT_FIELD}"`);
    expect(html).toContain('<form method="post" action="/public/test-form?lang=en" data-captcha');
    expect(html).toContain('<script src="/public/assets/captcha.js" defer');
    expect(html).toContain("<noscript>");
    expect(html).toContain('href="https://example.org/privacy"');
    // A light brand colour gets dark button text.
    expect(html).toContain("--brand-contrast:#111111");

    const german = await (await app.request(`${PATH}?lang=de`)).text();
    expect(german).toContain('<html lang="de">');
    expect(german).toContain("Absenden");
    expect(german).toContain("Datenschutzerklärung");
    const browser = await app.request(PATH, { headers: { "accept-language": "de-DE,de;q=0.9,en;q=0.5" } });
    expect(await browser.text()).toContain("Pflichtfelder sind mit * gekennzeichnet.");
  });

  it("accepts a valid submission with a solved challenge, once", async () => {
    const app = testApp();
    const token = challengeOf(await (await app.request(PATH)).text());
    const solution = solve(token);
    const accepted = await post(app, { ...valid, [CAPTCHA_FIELD]: solution });
    expect(accepted.status).toBe(200);
    expect(accepted.html).toContain("Thanks, Ada Example");

    const replay = await post(app, { ...valid, [CAPTCHA_FIELD]: solution });
    expect(replay.status).toBe(422);
    expect(replay.html).toContain("The security check failed. Please submit the form again.");
  });

  it("re-renders invalid submissions with errors and the answers given", async () => {
    const app = testApp();
    const result = await post(app, { name: "Ada <b>Example</b>", email: "ada@", topic: "repair" });
    expect(result.status).toBe(422);
    expect(result.html).toContain('role="alert"');
    expect(result.html).toContain('href="#f-email"');
    expect(result.html).toContain('value="Ada &lt;b&gt;Example&lt;/b&gt;"');
    expect(result.html).toMatch(/id="f-email"[^>]*value="ada@"|value="ada@"[^>]*id="f-email"/);
    expect(result.html).toMatch(/<input[^>]*aria-invalid="true"[^>]*aria-describedby="f-email-error"/);
    expect(result.html).toContain("Enter a valid email address.");
    expect(result.html).toContain("Please confirm to continue.");
    expect(result.html).toMatch(/value="repair"[^>]*checked/);
    // A fresh challenge for the next attempt.
    expect(challengeOf(result.html)).toEqual(expect.any(String));

    const german = await post(app, { name: "", email: "ada@example.org" }, `${PATH}?lang=de`);
    expect(german.html).toContain("Dieses Feld ist ein Pflichtfeld.");
  });

  it("rejects a filled honeypot and rate-limits per client", async () => {
    const app = testApp();
    const trapped = await post(app, { ...valid, [HONEYPOT_FIELD]: "https://spam.example.org" });
    expect(trapped.status).toBe(400);
    expect(trapped.html).toContain("We couldn&#39;t accept this submission");

    await post(app, valid);
    await post(app, valid);
    const limited = await post(app, valid);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(limited.html).toContain("Too many requests");
  });

  it("issues fresh challenges and limits the size of public posts", async () => {
    const app = testApp();
    const response = await app.request("/public/captcha/challenge");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { challenge: string; expiresIn: number };
    expect(body.challenge.split(".")).toHaveLength(5);
    expect(body.expiresIn).toBe(600);

    const large = await post(app, { ...valid, name: "x".repeat(300 * 1024) });
    expect(large.status).toBe(413);
    expect(large.html).toContain("The submission is too large");

    const script = await app.request("/public/assets/captcha.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/javascript");
  });
});

describe("captcha verification", () => {
  beforeEach(resetDatabase);

  it("accepts a valid solution once", async () => {
    const solution = solve(issueChallenge({ difficulty: 1000 }).token);
    expect(await verifySolution(getDb(), solution)).toEqual({ ok: true });
    expect(await verifySolution(getDb(), solution)).toEqual({ ok: false, reason: "reused" });
  });

  it("rejects wrong work, expired, tampered and malformed solutions", async () => {
    const challenge = issueChallenge({ difficulty: 1000 });
    const solution = solve(challenge.token);
    const number = Number(solution.split(".").at(-1));
    const wrong = `${challenge.token}.${(number + 1) % 1001}`;
    expect(await verifySolution(getDb(), wrong)).toEqual({ ok: false, reason: "wrong" });
    expect(await verifySolution(getDb(), `${challenge.token}.5000`)).toEqual({ ok: false, reason: "wrong" });

    const old = issueChallenge({ difficulty: 1000, now: Date.now() - 11 * 60_000 });
    expect(await verifySolution(getDb(), solve(old.token))).toEqual({ ok: false, reason: "expired" });

    // A lower difficulty or a later expiry invalidates the signature.
    const [salt, hash, max, expires, signature, n] = solution.split(".");
    const easier = [salt, hash, "1", expires, signature, n].join(".");
    expect(Number(max)).toBe(1000);
    expect(await verifySolution(getDb(), easier)).toEqual({ ok: false, reason: "tampered" });
    const later = [salt, hash, max, String(Number(expires) + 3600), signature, n].join(".");
    expect(await verifySolution(getDb(), later)).toEqual({ ok: false, reason: "tampered" });

    expect(await verifySolution(getDb(), "")).toEqual({ ok: false, reason: "missing" });
    expect(await verifySolution(getDb(), undefined)).toEqual({ ok: false, reason: "missing" });
    expect(await verifySolution(getDb(), "a.b.c")).toEqual({ ok: false, reason: "malformed" });
    // The untouched solution still works afterwards.
    expect(await verifySolution(getDb(), solution)).toEqual({ ok: true });
  });
});
