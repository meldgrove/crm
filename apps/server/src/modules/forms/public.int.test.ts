import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contacts,
  customFieldDefinitions,
  forms,
  formSubmissions,
  notifications,
  settings,
  teams,
  users,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import type { WebhookPayload } from "../../core/events";
import { createApp } from "../../http/app";
import { CAPTCHA_FIELD } from "../../public/captcha";
import { HONEYPOT_FIELD } from "../../public/intake";
import { createTeam, createUser, resetDatabase } from "../../test/helpers";
import { mergeFields } from "./fields";
import { SUBMIT_LIMIT } from "./public";

const app = createApp();

/** Finds the number for a challenge token, as the browser script does. */
function solve(token: string): string {
  const [salt, challenge, max] = token.split(".");
  for (let number = 0; number <= Number(max); number++) {
    if (createHash("sha256").update(`${salt}${number}`).digest("hex") === challenge)
      return `${token}.${number}`;
  }
  throw new Error("no solution");
}

function challengeOf(html: string): string {
  const match = /data-challenge="([^"]+)"/.exec(html);
  if (!match) throw new Error("no challenge in page");
  return match[1]!;
}

async function get(path: string, headers: Record<string, string> = {}) {
  const response = await app.request(path, { headers });
  return { status: response.status, html: await response.text(), headers: response.headers };
}

async function post(path: string, fields: Record<string, string | string[]>) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(key, item);
  }
  const response = await app.request(path, { method: "POST", body });
  return { status: response.status, html: await response.text(), headers: response.headers };
}

/** The `data` of a webhook delivery's payload. */
const dataOf = (delivery: { payload: unknown }) => (delivery.payload as WebhookPayload).data;

async function subscribe() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

const QUESTIONS = [
  { id: "email", type: "email", label: "Email", required: true },
  { id: "first", type: "short_text", label: "First name", required: true },
  { id: "last", type: "short_text", label: "Last name", required: false },
  { id: "size", type: "number", label: "People at home", required: false },
  {
    id: "topic",
    type: "single_choice",
    label: "Topic",
    required: true,
    options: [
      { value: "garden", label: "Community garden" },
      { value: "repair", label: "Repair café" },
    ],
  },
  {
    id: "days",
    type: "multiple_choice",
    label: "Days",
    required: false,
    options: [
      { value: "sat", label: "Saturday" },
      { value: "sun", label: "Sunday" },
    ],
  },
  { id: "news", type: "checkbox", label: "Send me news", required: false },
] as const;

async function makeForm(values: Partial<typeof forms.$inferInsert> = {}) {
  const owner = await createUser({ name: "Olga Owner" });
  const { fields } = mergeFields(
    [],
    QUESTIONS.map((field) => ({ ...field, options: "options" in field ? [...field.options] : undefined })),
    new Set(),
  );
  const [form] = await getDb()
    .insert(forms)
    .values({
      title: "Neighbourhood survey",
      description: "Tell us what you need.\n\nIt takes two minutes.",
      slug: "survey",
      status: "published",
      fields,
      captcha: false,
      ownerId: owner.id,
      ...values,
    })
    .returning();
  return { form: form!, owner };
}

const VALID = {
  email: "Ada@Example.org",
  first: "Ada",
  last: "Example",
  size: "3",
  topic: "repair",
  days: ["sat", "sun"],
  news: "yes",
};

describe("public form pages", () => {
  beforeEach(resetDatabase);

  it("renders published forms only, in the negotiated language", async () => {
    await getDb().insert(settings).values({ key: "organizationName", value: "Example Garden Club" });
    await makeForm({ locale: "de" });
    const page = await get("/public/forms/survey?lang=en");
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.html).toContain('<html lang="en">');
    expect(page.html).toContain("<h1>Neighbourhood survey</h1>");
    expect(page.html).toContain("Example Garden Club");
    expect(page.html).toContain('<p class="muted">Tell us what you need.</p>');
    expect(page.html).toContain(
      '<form method="post" action="/public/forms/survey?lang=en" target="_self" novalidate',
    );
    expect(page.html).toMatch(/<input[^>]*type="email"[^>]*id="f-email"|id="f-email"[^>]*type="email"/);
    expect(page.html).toMatch(/autocomplete="email"/);
    expect(page.html).toContain('value="repair"');
    expect(page.html).toContain(`name="${HONEYPOT_FIELD}"`);
    // Without the security check: no script, no challenge.
    expect(page.html).not.toContain("captcha.js");
    expect(page.html).not.toContain("data-captcha");

    // The form's language decides when neither the link nor the browser does.
    const german = await get("/public/forms/survey");
    expect(german.html).toContain('<html lang="de">');
    expect(german.html).toContain("Absenden");

    await getDb().update(forms).set({ status: "draft" });
    expect((await get("/public/forms/survey")).status).toBe(404);
    expect((await get("/public/forms/unknown")).status).toBe(404);
    expect((await get("/public/forms/Bad%20Slug")).status).toBe(404);

    await getDb().update(forms).set({ status: "closed" });
    const closed = await get("/public/forms/survey?lang=en");
    expect(closed.status).toBe(200);
    expect(closed.html).toContain("This form is closed");
    expect(closed.html).not.toContain("<form");

    await getDb().update(forms).set({ status: "published", deletedAt: new Date() });
    expect((await get("/public/forms/survey")).status).toBe(404);
  });

  it("re-renders invalid answers with errors and the values given", async () => {
    await makeForm();
    const result = await post("/public/forms/survey?lang=en", {
      email: "ada@",
      first: "Ada <b>Example</b>",
      size: "many",
      topic: "unknown",
      days: ["sun"],
    });
    expect(result.status).toBe(422);
    expect(result.html).toContain('role="alert"');
    expect(result.html).toContain('href="#f-email"');
    expect(result.html).toContain("Enter a valid email address.");
    expect(result.html).toContain("Enter a number, for example 1,234.56.");
    expect(result.html).toContain("Choose one of the options.");
    expect(result.html).toContain('value="Ada &lt;b&gt;Example&lt;/b&gt;"');
    expect(result.html).toMatch(/value="many"/);
    expect(result.html).toMatch(/value="sun"[^>]*checked/);
    expect(await getDb().select().from(formSubmissions)).toHaveLength(0);

    const german = await post("/public/forms/survey?lang=de", { email: "ada@example.org" });
    expect(german.html).toContain("Dieses Feld ist ein Pflichtfeld.");
  });

  it("requires a solved security check when the form has one, once per challenge", async () => {
    await makeForm({ captcha: true });
    const page = await get("/public/forms/survey?lang=en");
    expect(page.html).toContain('<script src="/public/assets/captcha.js" defer');
    expect(page.html).toMatch(/<form [^>]*data-captcha[ >=]/);
    const missing = await post("/public/forms/survey?lang=en", VALID);
    expect(missing.status).toBe(422);
    expect(missing.html).toContain("The security check failed. Please submit the form again.");
    expect(missing.html).toContain('value="Ada"');

    const solution = solve(challengeOf(page.html));
    const accepted = await post("/public/forms/survey?lang=en", { ...VALID, [CAPTCHA_FIELD]: solution });
    expect(accepted.status).toBe(303);
    const replay = await post("/public/forms/survey?lang=en", { ...VALID, [CAPTCHA_FIELD]: solution });
    expect(replay.status).toBe(422);
    expect(await getDb().select().from(formSubmissions)).toHaveLength(1);
  });

  it("refuses a filled honeypot and limits submissions per visitor", async () => {
    await makeForm();
    const trapped = await post("/public/forms/survey", {
      ...VALID,
      [HONEYPOT_FIELD]: "https://spam.example.org",
    });
    expect(trapped.status).toBe(400);
    expect(await getDb().select().from(formSubmissions)).toHaveLength(0);
    for (let index = 1; index < SUBMIT_LIMIT; index++) {
      await post("/public/forms/survey", { [HONEYPOT_FIELD]: "x" });
    }
    const limited = await post("/public/forms/survey", VALID);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await getDb().select().from(formSubmissions)).toHaveLength(0);
  });

  it("stores the answers, shows the thank-you page, sends the webhook and notifies the owner", async () => {
    await subscribe();
    const { form, owner } = await makeForm({ successMessage: "Thanks!\nWe'll be in touch." });
    await getDb()
      .update(users)
      .set({ preferences: { locale: "de" } })
      .where(eq(users.id, owner.id));
    const result = await post("/public/forms/survey?lang=en", VALID);
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe("/public/forms/survey/sent?lang=en");

    const [submission] = await getDb().select().from(formSubmissions);
    expect(submission).toMatchObject({
      formId: form.id,
      locale: "en",
      contactId: null,
      contactOutcome: null,
      answers: {
        email: "Ada@Example.org",
        first: "Ada",
        last: "Example",
        size: 3,
        topic: "repair",
        days: ["sat", "sun"],
        news: true,
      },
    });

    const thanks = await get("/public/forms/survey/sent?lang=en");
    expect(thanks.status).toBe(200);
    expect(thanks.html).toContain("Thanks!<br/>We&#39;ll be in touch.");
    expect(thanks.html).toContain("Send another response");
    await getDb().update(forms).set({ successMessage: null });
    expect((await get("/public/forms/survey/sent?lang=de")).html).toContain(
      "Wir haben deine Angaben erhalten.",
    );

    const deliveries = await getDb().select().from(webhookDeliveries);
    expect(deliveries.map((delivery) => delivery.topic)).toEqual(["form.submission_created"]);
    expect(dataOf(deliveries[0]!)).toEqual({
      id: submission!.id,
      form: { id: form.id, title: "Neighbourhood survey", slug: "survey" },
      answers: submission!.answers,
      answersByLabel: {
        Email: "Ada@Example.org",
        "First name": "Ada",
        "Last name": "Example",
        "People at home": 3,
        Topic: "Repair café",
        Days: ["Saturday", "Sunday"],
        "Send me news": true,
      },
      contactId: null,
      contactOutcome: null,
      locale: "en",
      createdAt: submission!.createdAt.toISOString(),
    });
    expect(await getDb().select().from(contacts)).toHaveLength(0);

    const [notification] = await getDb().select().from(notifications);
    expect(notification).toMatchObject({
      userId: owner.id,
      type: "form_submission",
      title: "Neighbourhood survey",
      body: "Neue Einsendung",
      entityType: "form",
      entityId: form.id,
    });
  });

  it("leaves a new contact without an owner or team that is no longer available", async () => {
    const team = await createTeam("Former team");
    const { owner } = await makeForm({
      contactMode: "contact",
      contactMapping: { email: "email" },
      teamId: team.id,
    });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, owner.id));
    await getDb().update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, team.id));
    expect((await post("/public/forms/survey", VALID)).status).toBe(303);
    expect(await getDb().select().from(contacts)).toMatchObject([{ ownerId: null, teamId: null }]);
  });

  it("creates a contact from mapped answers with the form's owner, team and tags", async () => {
    await subscribe();
    const team = await createTeam("Garden team");
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "household", label: "Household", type: "number" });
    const { form, owner } = await makeForm({
      contactMode: "contact",
      contactMapping: { email: "email", first: "firstName", last: "lastName", size: "custom.household" },
      contactTags: ["Survey 2027"],
      teamId: team.id,
    });
    expect((await post("/public/forms/survey", VALID)).status).toBe(303);

    const [contact] = await getDb().select().from(contacts);
    expect(contact).toMatchObject({
      firstName: "Ada",
      lastName: "Example",
      email: "ada@example.org",
      ownerId: owner.id,
      teamId: team.id,
      source: "form",
      tags: ["Survey 2027"],
      customFields: { household: 3 },
      createdByKind: "public_form",
      createdById: form.id,
    });
    const [submission] = await getDb().select().from(formSubmissions);
    expect(submission).toMatchObject({ contactId: contact!.id, contactOutcome: "created" });

    const entries = await getDb().select().from(activities).where(eq(activities.entityId, contact!.id));
    const entry = entries.find((item) => item.type === "form_submission");
    expect(entry).toMatchObject({
      title: "Neighbourhood survey",
      relatedType: "form",
      relatedId: form.id,
      metadata: { formId: form.id, submissionId: submission!.id, outcome: "created" },
      actorKind: "public_form",
    });
    expect(entry!.body).toContain("Topic: Repair café");

    const deliveries = await getDb().select().from(webhookDeliveries);
    expect(deliveries.map((delivery) => delivery.topic).sort()).toEqual([
      "contact.created",
      "form.submission_created",
    ]);
    const event = deliveries.find((delivery) => delivery.topic === "form.submission_created")!;
    expect(dataOf(event)).toMatchObject({ contactId: contact!.id, contactOutcome: "created" });
    const created = deliveries.find((delivery) => delivery.topic === "contact.created")!;
    expect(dataOf(created)).toMatchObject({ id: contact!.id, customFields: { household: 3 } });
    const audited = await getDb().select().from(auditLog).where(eq(auditLog.entityId, contact!.id));
    expect(audited).toMatchObject([
      { action: "create", entityType: "contact", actorKind: "public_form", actorId: form.id },
    ]);
    expect(audited[0]!.changes).toMatchObject({ email: "ada@example.org", customFields: { household: 3 } });
  });

  it("links an existing contact without changing it and answers the same way", async () => {
    await subscribe();
    const someone = await createUser();
    const [existing] = await getDb()
      .insert(contacts)
      .values({
        firstName: "Adelheid",
        lastName: null,
        email: "other@example.org",
        additionalEmails: ["ada@example.org"],
        ownerId: someone.id,
        tags: ["Donor"],
      })
      .returning();
    const { form } = await makeForm({
      contactMode: "contact",
      contactMapping: { email: "email", first: "firstName", last: "lastName" },
      contactTags: ["Survey 2027"],
    });
    const created = await post("/public/forms/survey?lang=en", { ...VALID, email: "new@example.org" });
    const matched = await post("/public/forms/survey?lang=en", VALID);
    expect(matched.status).toBe(created.status);
    expect(matched.headers.get("location")).toBe(created.headers.get("location"));

    const [after] = await getDb().select().from(contacts).where(eq(contacts.id, existing!.id));
    expect(after).toEqual(existing);
    const submission = (await getDb().select().from(formSubmissions)).find(
      (row) => row.contactId === existing!.id,
    );
    expect(submission).toMatchObject({ contactOutcome: "matched" });
    const [entry] = await getDb().select().from(activities).where(eq(activities.entityId, existing!.id));
    expect(entry).toMatchObject({
      type: "form_submission",
      metadata: { outcome: "matched" },
      relatedId: form.id,
    });
    const topics = (await getDb().select().from(webhookDeliveries)).map((delivery) => delivery.topic).sort();
    // Only the new address created a contact.
    expect(topics).toEqual(["contact.created", "form.submission_created", "form.submission_created"]);
  });

  it("refuses submissions once the form is closed", async () => {
    await makeForm();
    await getDb().update(forms).set({ status: "closed" });
    const result = await post("/public/forms/survey?lang=en", VALID);
    expect(result.status).toBe(409);
    expect(result.html).toContain("isn&#39;t accepting responses");
    expect(await getDb().select().from(formSubmissions)).toHaveLength(0);
  });

  it("can be embedded on other websites, and only the form pages can", async () => {
    await makeForm({ captcha: true });
    const embedded = await get("/public/forms/survey?embed=1&lang=en");
    expect(embedded.status).toBe(200);
    expect(embedded.html).not.toContain("site-header");
    expect(embedded.html).not.toContain("site-footer");
    expect(embedded.html).toContain('<body class="embed">');
    expect(embedded.html).toContain('<base target="_blank"/>');
    expect(embedded.html).toContain('action="/public/forms/survey?embed=1&amp;lang=en" target="_self"');
    expect(embedded.html).toContain('<script src="/public/assets/captcha.js" defer');
    expect(embedded.headers.get("x-frame-options")).toBeNull();
    const policy = embedded.headers.get("content-security-policy")!;
    expect(policy).toContain("frame-ancestors *");
    expect(policy).not.toContain("frame-ancestors 'none'");
    expect(policy).toContain("default-src 'self'");

    // The normal page can be framed too; the thank-you page keeps the embed mode.
    expect((await get("/public/forms/survey")).headers.get("content-security-policy")).toContain(
      "frame-ancestors *",
    );
    await getDb().update(forms).set({ captcha: false });
    const sent = await post("/public/forms/survey?embed=1&lang=en", VALID);
    expect(sent.headers.get("location")).toBe("/public/forms/survey/sent?embed=1&lang=en");
    const thanks = await get(sent.headers.get("location")!);
    expect(thanks.html).toContain('<body class="embed">');
    expect(thanks.headers.get("content-security-policy")).toContain("frame-ancestors *");

    // Everything else stays unframeable.
    for (const path of ["/public/captcha/challenge", "/api/v1/forms", "/"]) {
      const other = await get(path);
      expect(other.headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
      expect(other.headers.get("x-frame-options"), path).toBe("SAMEORIGIN");
    }
  });
});
