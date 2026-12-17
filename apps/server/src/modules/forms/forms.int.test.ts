import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import Papa from "papaparse";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contacts,
  customFieldDefinitions,
  fieldPermissions,
  formSubmissions,
  forms,
} from "../../db/schema";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

const QUESTIONS = [
  { type: "email", label: "Email", required: true },
  { type: "short_text", label: "First name" },
  { type: "short_text", label: "Last name" },
  {
    type: "single_choice",
    label: "How did you hear about us?",
    options: [{ label: "Newsletter" }, { label: "Friends" }, { label: "Café Größe" }],
  },
  { type: "multiple_choice", label: "Interests", options: [{ label: "Garden" }, { label: "Repair" }] },
  { type: "number", label: "Guests" },
  { type: "checkbox", label: "Keep me posted" },
];

type Field = {
  id: string;
  type: string;
  label: string;
  options: { value: string; label: string; removed: boolean }[];
};

async function createForm(cookie: string, body: Record<string, unknown> = {}) {
  const response = await request("POST", "/api/v1/forms", {
    cookie,
    body: { title: "Volunteer sign-up", fields: QUESTIONS, ...body },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { id: string; slug: string; fields: Field[] } & Record<string, unknown>;
}

const byLabel = (fields: Field[], label: string) => fields.find((field) => field.label === label)!;

async function addSubmission(
  formId: string,
  answers: Record<string, unknown>,
  extra: Partial<typeof formSubmissions.$inferInsert> = {},
) {
  const [row] = await getDb()
    .insert(formSubmissions)
    .values({ formId, answers, locale: "en", ...extra })
    .returning();
  return row!;
}

describe("forms API", () => {
  beforeEach(resetDatabase);

  it("is described in the OpenAPI document", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const paths = Object.keys(response.body.paths);
    for (const path of [
      "/forms",
      "/forms/{id}",
      "/forms/{id}/publish",
      "/forms/{id}/close",
      "/forms/{id}/reopen",
      "/forms/{id}/duplicate",
      "/forms/{id}/submissions",
      "/forms/{id}/submissions/export",
      "/submissions",
      "/submissions/{id}",
    ]) {
      expect(paths, path).toContain(path);
    }
    expect(response.body.components.schemas).toHaveProperty("Form");
    expect(response.body.components.schemas).toHaveProperty("FormSubmissionDetail");
  });

  it("creates a draft with question ids, option values and a unique address", async () => {
    const { user, cookie } = await session({ name: "Mia Member" });
    const form = await createForm(cookie, { description: "Join the spring clean-up" });
    expect(form).toMatchObject({
      title: "Volunteer sign-up",
      slug: "volunteer-sign-up",
      status: "draft",
      locale: "en",
      contactMode: "none",
      captcha: true,
      owner: { id: user.id, label: "Mia Member" },
      access: "manage",
      submissionCount: 0,
      removedFields: [],
      publicUrl: "http://localhost:3000/public/forms/volunteer-sign-up",
    });
    expect(form.fields).toHaveLength(QUESTIONS.length);
    expect(new Set(form.fields.map((field) => field.id)).size).toBe(QUESTIONS.length);
    for (const field of form.fields) expect(field.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
    expect(byLabel(form.fields, "How did you hear about us?").options).toEqual([
      { value: "newsletter", label: "Newsletter", removed: false },
      { value: "friends", label: "Friends", removed: false },
      { value: "cafe-grosse", label: "Café Größe", removed: false },
    ]);
    expect(byLabel(form.fields, "Email").options).toEqual([]);

    const second = await createForm(cookie);
    expect(second.slug).toBe("volunteer-sign-up-2");
    const taken = await request("POST", "/api/v1/forms", {
      cookie,
      body: { title: "Other", slug: "volunteer-sign-up" },
    });
    expect(taken.status).toBe(422);
    expect(taken.body.error.fields.slug).toEqual(["Another form uses this address"]);

    await addSubmission(form.id, {});
    await addSubmission(form.id, {});
    const list = await request("GET", "/api/v1/forms", { cookie });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    const listed = list.body.items.find((item: { id: string }) => item.id === form.id);
    expect(listed).toMatchObject({ submissionCount: 2, status: "draft" });
    expect(listed.lastSubmissionAt).toEqual(expect.any(String));
    expect(listed.fields).toBeUndefined();

    const search = await request("GET", "/api/v1/forms?q=sign-up-2", { cookie });
    expect(search.body.items.map((item: { id: string }) => item.id)).toEqual([second.id]);
    const drafts = await request("GET", "/api/v1/forms?status=published", { cookie });
    expect(drafts.body.total).toBe(0);

    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, form.id), eq(auditLog.action, "create")));
    expect(entry).toMatchObject({ entityType: "form", actorId: user.id });
  });

  it("validates questions and the contact mapping", async () => {
    const { cookie } = await session();
    await getDb()
      .insert(customFieldDefinitions)
      .values([
        { entityType: "contact", key: "household_size", label: "Household size", type: "number" },
        { entityType: "contact", key: "old_note", label: "Old note", type: "text", isArchived: true },
      ]);

    const noOptions = await request("POST", "/api/v1/forms", {
      cookie,
      body: { title: "T", fields: [{ type: "dropdown", label: "Pick", options: [] }] },
    });
    expect(noOptions.status).toBe(422);
    expect(noOptions.body.error.fields["fields.0.options"]).toEqual(["Add at least one option"]);
    const repeated = await request("POST", "/api/v1/forms", {
      cookie,
      body: {
        title: "T",
        fields: [
          { id: "a", type: "short_text", label: "A" },
          { id: "a", type: "short_text", label: "B" },
          { type: "dropdown", label: "Pick", options: [{ label: "Yes" }, { label: "yes" }] },
        ],
      },
    });
    expect(Object.keys(repeated.body.error.fields).sort()).toEqual(["fields.1.id", "fields.2.options"]);
    const blank = await request("POST", "/api/v1/forms", {
      cookie,
      body: { title: "T", fields: [{ type: "short_text", label: "  " }] },
    });
    expect(blank.body.error.fields["fields.0.label"]).toEqual(["Enter a question"]);

    const fields = [
      { id: "mail", type: "email", label: "Email", required: true },
      { id: "first", type: "short_text", label: "First name" },
      { id: "size", type: "number", label: "People at home" },
      { id: "note", type: "long_text", label: "Note" },
    ];
    const missingEmail = await request("POST", "/api/v1/forms", {
      cookie,
      body: { title: "T", fields, contactMode: "contact", contactMapping: { first: "firstName" } },
    });
    expect(missingEmail.status).toBe(422);
    expect(missingEmail.body.error.fields.contactMapping).toEqual([
      "Choose the question that fills the contact's email",
    ]);

    const wrong = await request("POST", "/api/v1/forms", {
      cookie,
      body: {
        title: "T",
        fields,
        contactMode: "contact",
        contactMapping: {
          mail: "email",
          first: "email",
          note: "firstName",
          size: "custom.old_note",
          ghost: "lastName",
        },
      },
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.fields).toEqual({
      "contactMapping.first": ["This question can't fill that contact field"],
      "contactMapping.note": ["This question can't fill that contact field"],
      "contactMapping.size": ["Choose a contact field"],
      "contactMapping.ghost": ["This question doesn't exist"],
    });

    const optionalEmail = await request("POST", "/api/v1/forms", {
      cookie,
      body: {
        title: "T",
        fields: [{ ...fields[0], required: false }, fields[1]],
        contactMode: "contact",
        contactMapping: { mail: "email" },
      },
    });
    expect(optionalEmail.body.error.fields.contactMapping).toEqual([
      "The question that fills the contact's email must be required",
    ]);

    const duplicate = await request("POST", "/api/v1/forms", {
      cookie,
      body: {
        title: "T",
        fields: [...fields, { id: "first2", type: "short_text", label: "Given name" }],
        contactMode: "contact",
        contactMapping: { mail: "email", first: "firstName", first2: "firstName" },
      },
    });
    expect(duplicate.body.error.fields).toEqual({
      "contactMapping.first2": ["Another question already fills that contact field"],
    });

    const valid = await request("POST", "/api/v1/forms", {
      cookie,
      body: {
        title: "T",
        fields,
        contactMode: "contact",
        contactMapping: { mail: "email", first: "firstName", size: "custom.household_size" },
        contactTags: ["Volunteers", "volunteers", " Spring "],
      },
    });
    expect(valid.status).toBe(200);
    expect(valid.body.contactMapping).toEqual({
      mail: "email",
      first: "firstName",
      size: "custom.household_size",
    });
    expect(valid.body.contactTags).toEqual(["Volunteers", "Spring"]);

    // Removing the email question in contact mode is refused…
    const removeEmail = await request("PATCH", `/api/v1/forms/${valid.body.id}`, {
      cookie,
      body: { fields: fields.slice(1) },
    });
    expect(removeEmail.status).toBe(422);
    expect(removeEmail.body.error.fields.contactMapping).toBeDefined();
    // …while removing another mapped question drops its mapping.
    const removeFirst = await request("PATCH", `/api/v1/forms/${valid.body.id}`, {
      cookie,
      body: { fields: [fields[0], fields[2], fields[3]] },
    });
    expect(removeFirst.status).toBe(200);
    expect(removeFirst.body.contactMapping).toEqual({ mail: "email", size: "custom.household_size" });

    const publish = await request("POST", `/api/v1/forms/${valid.body.id}/publish`, { cookie });
    expect(publish.status).toBe(200);
  });

  it("connects questions only to contact fields the person may change", async () => {
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "gift_aid", label: "Gift aid", type: "text" });
    await getDb().insert(fieldPermissions).values({
      entityType: "contact",
      fieldKey: "custom.gift_aid",
      principalType: "role",
      principalId: "manager",
    });
    const { user, cookie } = await session();
    const manager = await session({ role: "manager" });
    const fields = [
      { id: "mail", type: "email", label: "Email", required: true },
      { id: "gift", type: "short_text", label: "Gift aid" },
      { id: "other", type: "short_text", label: "Other" },
    ];
    const allowed = { mail: "email" };
    const restricted = { mail: "email", gift: "custom.gift_aid" };
    const create = (as: string, contactMapping: Record<string, string>) =>
      request("POST", "/api/v1/forms", {
        cookie: as,
        body: { title: "Donors", fields, contactMode: "contact", contactMapping, ownerId: user.id },
      });
    const refused = await create(cookie, restricted);
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields).toEqual({
      "contactMapping.gift": ["You can't change this contact field"],
    });

    const own = await create(cookie, allowed);
    const change = (id: string, body: Record<string, unknown>) =>
      request("PATCH", `/api/v1/forms/${id}`, { cookie, body });
    expect((await change(own.body.id, { contactMapping: restricted })).status).toBe(422);

    // A connection somebody else made stays, but can't move to another question.
    const form = await create(manager.cookie, restricted);
    expect(form.status).toBe(200);
    const id = form.body.id as string;
    expect((await change(id, { title: "Friends", contactMapping: restricted })).status).toBe(200);
    expect((await change(id, { contactMapping: { mail: "email", other: "custom.gift_aid" } })).status).toBe(
      422,
    );
    const copy = await request("POST", `/api/v1/forms/${id}/duplicate`, { cookie });
    expect(copy.body).toMatchObject({ contactMode: "contact", contactMapping: allowed });
  });

  it("keeps question ids stable and earlier answers readable when questions change", async () => {
    const { cookie } = await session();
    const form = await createForm(cookie);
    const email = byLabel(form.fields, "Email");
    const heard = byLabel(form.fields, "How did you hear about us?");
    const guests = byLabel(form.fields, "Guests");
    const interests = byLabel(form.fields, "Interests");
    await addSubmission(form.id, { [email.id]: "ada@example.org", [heard.id]: "friends", [guests.id]: 2 });

    const inputs = form.fields.map((field) => ({
      id: field.id,
      type: field.type,
      label: field.label,
      options: field.options.map(({ value, label }) => ({ value, label })),
    }));
    const changeType = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: {
        fields: inputs.map((field) => (field.id === guests.id ? { ...field, type: "short_text" } : field)),
      },
    });
    expect(changeType.status).toBe(422);
    expect(Object.keys(changeType.body.error.fields)).toEqual([
      `fields.${inputs.findIndex((field) => field.id === guests.id)}.type`,
    ]);
    // Unanswered questions may change their type.
    const unanswered = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: {
        fields: inputs.map((field) => (field.id === interests.id ? { ...field, type: "short_text" } : field)),
      },
    });
    expect(unanswered.status).toBe(200);
    expect(byLabel(unanswered.body.fields, "Interests").options).toEqual([]);

    const changed = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: {
        fields: [
          {
            ...inputs.find((field) => field.id === heard.id)!,
            label: "Where did you hear about us?",
            options: [{ value: "newsletter", label: "Our newsletter" }, { label: "Radio" }],
          },
          inputs.find((field) => field.id === email.id),
          { type: "date", label: "Arrival" },
        ],
      },
    });
    expect(changed.status).toBe(200);
    const after = changed.body as { fields: Field[]; removedFields: Field[] };
    expect(after.fields.map((field) => field.label)).toEqual([
      "Where did you hear about us?",
      "Email",
      "Arrival",
    ]);
    expect(after.fields[0]!.id).toBe(heard.id);
    expect(after.fields[0]!.options).toEqual([
      { value: "newsletter", label: "Our newsletter", removed: false },
      { value: "radio", label: "Radio", removed: false },
      { value: "friends", label: "Friends", removed: true },
      { value: "cafe-grosse", label: "Café Größe", removed: true },
    ]);
    // Only answered questions stay as removed ones.
    expect(after.removedFields.map((field) => field.id)).toEqual([guests.id]);

    const submissions = await request("GET", `/api/v1/forms/${form.id}/submissions`, { cookie });
    const detail = await request("GET", `/api/v1/submissions/${submissions.body.items[0].id}`, { cookie });
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("private, no-store");
    expect(detail.body.answers).toEqual({
      [email.id]: "ada@example.org",
      [heard.id]: "friends",
      [guests.id]: 2,
    });
    expect(detail.body.fields.find((field: Field) => field.id === guests.id)).toMatchObject({
      label: "Guests",
      removed: true,
    });

    // Sending a removed question's id again brings it back.
    const restored = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: {
        fields: [
          ...after.fields.map(({ id, type, label, options }) => ({
            id,
            type,
            label,
            options: options
              .filter((option) => !option.removed)
              .map(({ value, label }) => ({ value, label })),
          })),
          { id: guests.id, type: "number", label: "Guests" },
        ],
      },
    });
    expect(restored.body.fields.map((field: Field) => field.id)).toContain(guests.id);
    expect(restored.body.removedFields).toEqual([]);
  });

  it("publishes, closes, reopens, renames, duplicates and deletes", async () => {
    const { user, cookie } = await session();
    const empty = await request("POST", "/api/v1/forms", { cookie, body: { title: "Empty" } });
    const refused = await request("POST", `/api/v1/forms/${empty.body.id}/publish`, { cookie });
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields.fields).toEqual(["Add at least one question"]);

    const form = await createForm(cookie, { successMessage: "See you soon!", captcha: false });
    expect((await request("POST", `/api/v1/forms/${form.id}/close`, { cookie })).status).toBe(409);
    expect((await request("POST", `/api/v1/forms/${form.id}/publish`, { cookie })).body.status).toBe(
      "published",
    );
    expect((await request("POST", `/api/v1/forms/${form.id}/publish`, { cookie })).status).toBe(409);
    expect((await request("POST", `/api/v1/forms/${form.id}/close`, { cookie })).body.status).toBe("closed");
    expect((await request("POST", `/api/v1/forms/${form.id}/reopen`, { cookie })).body.status).toBe(
      "published",
    );

    const renamed = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: { title: "Spring volunteers", slug: "Spring-2027", locale: "de" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ title: "Spring volunteers", slug: "spring-2027", locale: "de" });
    const badSlug = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: { slug: "no spaces" },
    });
    expect(badSlug.status).toBe(422);

    const copy = await request("POST", `/api/v1/forms/${form.id}/duplicate`, { cookie });
    expect(copy.status).toBe(200);
    expect(copy.body).toMatchObject({
      title: "Spring volunteers (copy)",
      slug: "spring-2027-copy",
      status: "draft",
      successMessage: "See you soon!",
      captcha: false,
      owner: { id: user.id },
      submissionCount: 0,
    });
    expect(copy.body.fields.map((field: Field) => field.label)).toEqual(
      form.fields.map((field) => field.label),
    );

    expect((await request("DELETE", `/api/v1/forms/${form.id}`, { cookie })).status).toBe(200);
    expect((await request("GET", `/api/v1/forms/${form.id}`, { cookie })).status).toBe(404);
    const [row] = await getDb().select().from(forms).where(eq(forms.id, form.id));
    expect(row!.deletedAt).not.toBeNull();
    // The address is free again.
    const reuse = await request("PATCH", `/api/v1/forms/${copy.body.id}`, {
      cookie,
      body: { slug: "spring-2027" },
    });
    expect(reuse.body.slug).toBe("spring-2027");
  });

  it("follows owner, team and sharing; viewers read only; API keys need scopes and access", async () => {
    const team = await createTeam("Garden team");
    const owner = await session({ name: "Olga Owner", teams: [{ id: team.id }] });
    const teammate = await session({ teams: [{ id: team.id }] });
    const lead = await session({ teams: [{ id: team.id, role: "lead" }] });
    const stranger = await session();
    const viewer = await session({ role: "viewer", teams: [{ id: team.id }] });

    const form = await createForm(owner.cookie, { teamId: team.id });
    const foreignTeam = await createTeam("Other");
    const notMine = await request("POST", "/api/v1/forms", {
      cookie: stranger.cookie,
      body: { title: "X", teamId: foreignTeam.id },
    });
    expect(notMine.status).toBe(422);
    expect(notMine.body.error.fields.teamId).toBeDefined();

    expect((await request("GET", `/api/v1/forms/${form.id}`, { cookie: stranger.cookie })).status).toBe(404);
    expect((await request("GET", "/api/v1/forms", { cookie: stranger.cookie })).body.total).toBe(0);

    // Team members write; deleting and changing owner or team needs manage.
    const teamRead = await request("GET", `/api/v1/forms/${form.id}`, { cookie: teammate.cookie });
    expect(teamRead.body.access).toBe("write");
    expect(
      (
        await request("PATCH", `/api/v1/forms/${form.id}`, {
          cookie: teammate.cookie,
          body: { title: "Renamed" },
        })
      ).status,
    ).toBe(200);
    const ownerChange = await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie: teammate.cookie,
      body: { ownerId: teammate.user.id },
    });
    expect(ownerChange.status).toBe(403);
    expect((await request("DELETE", `/api/v1/forms/${form.id}`, { cookie: teammate.cookie })).status).toBe(
      403,
    );
    expect((await request("GET", `/api/v1/forms/${form.id}`, { cookie: lead.cookie })).body.access).toBe(
      "manage",
    );

    // Viewers read but never change.
    const viewerRead = await request("GET", `/api/v1/forms/${form.id}`, { cookie: viewer.cookie });
    expect(viewerRead.body.access).toBe("read");
    expect(
      (await request("PATCH", `/api/v1/forms/${form.id}`, { cookie: viewer.cookie, body: { title: "No" } }))
        .status,
    ).toBe(403);
    expect(
      (await request("POST", "/api/v1/forms", { cookie: viewer.cookie, body: { title: "No" } })).status,
    ).toBe(403);
    expect((await request("POST", `/api/v1/forms/${form.id}/close`, { cookie: viewer.cookie })).status).toBe(
      403,
    );

    // A read grant lets someone outside the team read the form and its submissions.
    const share = await request("PUT", `/api/v1/sharing/form/${form.id}`, {
      cookie: owner.cookie,
      body: { grants: [{ principalType: "user", principalId: stranger.user.id, level: "read" }] },
    });
    expect(share.status).toBe(200);
    expect((await request("GET", `/api/v1/forms/${form.id}`, { cookie: stranger.cookie })).body.access).toBe(
      "read",
    );
    expect(
      (await request("GET", `/api/v1/forms/${form.id}/submissions`, { cookie: stranger.cookie })).status,
    ).toBe(200);
    expect(
      (await request("PATCH", `/api/v1/forms/${form.id}`, { cookie: stranger.cookie, body: { title: "No" } }))
        .status,
    ).toBe(403);

    // API keys: scopes, plus access through a grant (keys belong to no team).
    const reader = await createApiKey({ scopes: ["forms:read"] });
    expect((await request("GET", `/api/v1/forms/${form.id}`, { token: reader.token })).status).toBe(404);
    const admin = await session({ role: "admin" });
    const keyShare = await request("PUT", `/api/v1/sharing/form/${form.id}`, {
      cookie: admin.cookie,
      body: { grants: [{ principalType: "api_key", principalId: reader.principal.id, level: "write" }] },
    });
    expect(keyShare.status).toBe(200);
    expect((await request("GET", `/api/v1/forms/${form.id}`, { token: reader.token })).status).toBe(200);
    const noScope = await request("PATCH", `/api/v1/forms/${form.id}`, {
      token: reader.token,
      body: { title: "No" },
    });
    expect(noScope.status).toBe(403);
    expect(noScope.body.error.message).toContain("forms:write");
    const noRead = await createApiKey({ scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/forms", { token: noRead.token })).status).toBe(403);

    const writer = await createApiKey({ scopes: ["forms:read", "forms:write"] });
    const created = await request("POST", "/api/v1/forms", {
      token: writer.token,
      body: { title: "From a key" },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ owner: null, access: "manage" });
    expect((await request("GET", "/api/v1/forms", { token: writer.token })).body.total).toBe(1);
  });

  it("lists, searches, filters, reads and deletes submissions", async () => {
    const team = await createTeam();
    const owner = await session({ teams: [{ id: team.id }] });
    const teammate = await session({ teams: [{ id: team.id }] });
    const form = await createForm(owner.cookie, { teamId: team.id });
    const email = byLabel(form.fields, "Email");
    const first = byLabel(form.fields, "First name");
    const [visible] = await getDb()
      .insert(contacts)
      .values({ firstName: "Ada", lastName: "Example", email: "ada@example.org", ownerId: owner.user.id })
      .returning();
    const [hidden] = await getDb()
      .insert(contacts)
      .values({ firstName: "Hidden", lastName: "Person", email: "hidden@example.org" })
      .returning();
    const old = await addSubmission(
      form.id,
      { [email.id]: "ada@example.org", [first.id]: "Ada" },
      { contactId: visible!.id, contactOutcome: "created", createdAt: new Date(Date.now() - 60_000) },
    );
    const matched = await addSubmission(
      form.id,
      { [email.id]: "hidden@example.org", [first.id]: "Jürgen" },
      { contactId: hidden!.id, contactOutcome: "matched" },
    );
    const plain = await addSubmission(
      form.id,
      { [first.id]: "Zoë" },
      { createdAt: new Date(Date.now() - 120_000) },
    );
    await getDb()
      .insert(activities)
      .values({
        entityType: "contact",
        entityId: hidden!.id,
        type: "form_submission",
        relatedType: "form",
        relatedId: form.id,
        metadata: { submissionId: matched.id },
        actorKind: "public_form",
      });

    const list = await request("GET", `/api/v1/forms/${form.id}/submissions`, { cookie: owner.cookie });
    expect(list.body.total).toBe(3);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([matched.id, old.id, plain.id]);
    expect(list.body.items[0]).toMatchObject({ contactOutcome: "matched", contact: null });
    expect(list.body.items[1]).toMatchObject({
      contactOutcome: "created",
      contact: { id: visible!.id, label: "Ada Example" },
    });

    const search = await request("GET", `/api/v1/forms/${form.id}/submissions?q=jurgen`, {
      cookie: owner.cookie,
    });
    expect(search.body.items.map((item: { id: string }) => item.id)).toEqual([matched.id]);
    const none = await request("GET", `/api/v1/forms/${form.id}/submissions?outcome=none`, {
      cookie: owner.cookie,
    });
    expect(none.body.items.map((item: { id: string }) => item.id)).toEqual([plain.id]);
    const created = await request("GET", `/api/v1/forms/${form.id}/submissions?outcome=created&pageSize=1`, {
      cookie: owner.cookie,
    });
    expect(created.body).toMatchObject({ total: 1, pageSize: 1 });

    // A contact's submissions, across readable forms.
    const forContact = await request("GET", `/api/v1/submissions?contactId=${visible!.id}`, {
      cookie: owner.cookie,
    });
    expect(forContact.status).toBe(200);
    expect(forContact.body.items).toMatchObject([
      { id: old.id, form: { id: form.id, label: "Volunteer sign-up" } },
    ]);
    expect(
      (await request("GET", `/api/v1/submissions?contactId=${hidden!.id}`, { cookie: owner.cookie })).status,
    ).toBe(404);

    // Deleting needs manage access; it removes the answers and the timeline entry.
    expect(
      (await request("DELETE", `/api/v1/submissions/${matched.id}`, { cookie: teammate.cookie })).status,
    ).toBe(403);
    expect(
      (await request("DELETE", `/api/v1/submissions/${matched.id}`, { cookie: owner.cookie })).status,
    ).toBe(200);
    expect((await request("GET", `/api/v1/submissions/${matched.id}`, { cookie: owner.cookie })).status).toBe(
      404,
    );
    // The timeline entry repeats the answers: it is removed, not only hidden.
    expect(
      await getDb()
        .select()
        .from(activities)
        .where(and(eq(activities.entityId, hidden!.id), eq(activities.type, "form_submission"))),
    ).toHaveLength(0);
    const [audit] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "form_submission"), eq(auditLog.action, "delete")));
    expect(audit).toMatchObject({
      entityId: matched.id,
      changes: { formId: form.id, contactId: hidden!.id },
    });
  });

  it("exports submissions as CSV with every question, the contact and the outcome", async () => {
    const { user, cookie } = await session();
    const viewer = await session({ role: "viewer" });
    const form = await createForm(cookie);
    const email = byLabel(form.fields, "Email");
    const heard = byLabel(form.fields, "How did you hear about us?");
    const interests = byLabel(form.fields, "Interests");
    const guests = byLabel(form.fields, "Guests");
    const keep = byLabel(form.fields, "Keep me posted");
    const first = byLabel(form.fields, "First name");
    const [contact] = await getDb()
      .insert(contacts)
      .values({ firstName: "=Ada", lastName: "Example", email: "ada@example.org", ownerId: user.id })
      .returning();
    await addSubmission(
      form.id,
      {
        [email.id]: "ada@example.org",
        [first.id]: '=HYPERLINK("https://example.org")',
        [heard.id]: "friends",
        [interests.id]: ["garden", "repair"],
        [guests.id]: -2,
        [keep.id]: true,
      },
      { contactId: contact!.id, contactOutcome: "matched" },
    );
    // Remove a question after it was answered.
    await request("PATCH", `/api/v1/forms/${form.id}`, {
      cookie,
      body: {
        fields: form.fields
          .filter((field) => field.id !== guests.id)
          .map(({ id, type, label, options }) => ({
            id,
            type,
            label,
            options: options.map(({ value, label }) => ({ value, label })),
          })),
      },
    });

    const response = await request("POST", `/api/v1/forms/${form.id}/submissions/export`, {
      cookie,
      body: {},
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toMatch(
      /filename="volunteer-sign-up-submissions-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const parsed = Papa.parse<string[]>(response.body as string, { skipEmptyLines: true });
    const [header, row] = parsed.data;
    expect(header).toEqual([
      "Submitted at",
      "Language",
      "Email",
      "First name",
      "Last name",
      "How did you hear about us?",
      "Interests",
      "Keep me posted",
      "Guests (removed)",
      "Contact",
      "Contact link",
      "Contact outcome",
    ]);
    expect(row!.slice(1)).toEqual([
      "en",
      "ada@example.org",
      '\'=HYPERLINK("https://example.org")',
      "",
      "Friends",
      "Garden; Repair",
      "Yes",
      "-2",
      "'=Ada Example",
      `http://localhost:3000/contacts/${contact!.id}`,
      "Unverified match",
    ]);

    const filtered = await request("POST", `/api/v1/forms/${form.id}/submissions/export`, {
      cookie,
      body: { outcome: "none" },
    });
    expect(Papa.parse(filtered.body as string, { skipEmptyLines: true }).data).toHaveLength(1);

    const audits = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "export"), eq(auditLog.entityId, form.id)))
      // Without an order, an index on created_at desc can return the newest first.
      .orderBy(auditLog.createdAt);
    expect(audits.map((entry) => entry.changes)).toEqual([
      { rowCount: 1, q: null, outcome: null },
      { rowCount: 0, q: null, outcome: "none" },
    ]);

    await request("PUT", `/api/v1/sharing/form/${form.id}`, {
      cookie,
      body: { grants: [{ principalType: "organization", principalId: null, level: "read" }] },
    });
    expect(
      (
        await request("POST", `/api/v1/forms/${form.id}/submissions/export`, {
          cookie: viewer.cookie,
          body: {},
        })
      ).status,
    ).toBe(403);
  });
});
