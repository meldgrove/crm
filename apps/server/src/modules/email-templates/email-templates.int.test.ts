import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import { objectGrants, settings } from "../../db/schema";
import { contextFor, createApiKey, createTeam, createUser, request, resetDatabase } from "../../test/helpers";
import { insertContact } from "../../email/test-support";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  previewEmail,
  templateCategories,
  updateTemplate,
} from "./service";

const listQuery = { page: 1, pageSize: 50 };

describe("email templates", () => {
  beforeEach(resetDatabase);

  it("follows the sharing rule: owner and manage access edit, team members read", async () => {
    const team = await createTeam("Youth");
    const owner = await createUser({ teams: [{ id: team.id }] });
    const teammate = await createUser({ teams: [{ id: team.id }] });
    const lead = await createUser({ teams: [{ id: team.id, role: "lead" }] });
    const outsider = await createUser();
    const grantee = await createUser();
    const template = await createTemplate(contextFor(owner), {
      name: "Welcome",
      subject: "Welcome, {{contact.firstName}}",
      bodyHtml: "<p>Hello</p>",
      category: "Onboarding",
      teamId: team.id,
    });
    expect(template).toMatchObject({ access: "manage", owner: { id: owner.id }, team: { label: "Youth" } });

    expect((await getTemplate(contextFor(teammate), template.id)).access).toBe("write");
    await expect(updateTemplate(contextFor(teammate), template.id, { name: "Mine" })).rejects.toMatchObject({
      status: 403,
    });
    expect((await updateTemplate(contextFor(lead), template.id, { name: "Hello" })).name).toBe("Hello");

    await expect(getTemplate(contextFor(outsider), template.id)).rejects.toMatchObject({ status: 404 });
    expect((await listTemplates(contextFor(outsider), listQuery)).total).toBe(0);

    await getDb().insert(objectGrants).values({
      entityType: "email_template",
      entityId: template.id,
      principalType: "user",
      principalId: grantee.id,
      level: "manage",
    });
    expect((await updateTemplate(contextFor(grantee), template.id, { category: "Events" })).category).toBe(
      "Events",
    );

    await deleteTemplate(contextFor(owner), template.id);
    await expect(getTemplate(contextFor(owner), template.id)).rejects.toMatchObject({ status: 404 });
  });

  it("lets members create, not viewers; API keys need the mailings scope", async () => {
    const viewer = await createUser({ role: "viewer" });
    await expect(
      createTemplate(contextFor(viewer), { name: "X", subject: "X", bodyHtml: "<p>x</p>" }),
    ).rejects.toMatchObject({ status: 403 });
    const { token } = await createApiKey({ scopes: ["mailings:read"] });
    const denied = await request("POST", "/api/v1/email-templates", {
      token,
      body: { name: "X", subject: "X", bodyHtml: "<p>x</p>" },
    });
    expect(denied.status).toBe(403);
    const { token: writer } = await createApiKey({ scopes: ["mailings:read", "mailings:write"] });
    const created = await request("POST", "/api/v1/email-templates", {
      token: writer,
      body: { name: "X", subject: "X", bodyHtml: "<p>x</p>" },
    });
    expect(created.status).toBe(200);
    expect(created.body.owner).toBeNull();
  });

  it("sanitizes bodies and rejects unknown merge fields", async () => {
    const member = await createUser();
    const template = await createTemplate(contextFor(member), {
      name: "Clean",
      subject: "Hi",
      bodyHtml:
        '<p onclick="x()">Hi<script>alert(1)</script> <a href="javascript:x()">x</a> <a href="{{unsubscribe.url}}">u</a></p>',
    });
    expect(template.bodyHtml).toBe(
      '<p>Hi <a>x</a> <a href="{{unsubscribe.url}}" target="_blank" rel="noopener noreferrer">u</a></p>',
    );
    await expect(
      createTemplate(contextFor(member), {
        name: "Typo",
        subject: "Hi {{first_name}}",
        bodyHtml: "<p>x</p>",
      }),
    ).rejects.toMatchObject({
      status: 422,
      fields: { subject: [expect.stringContaining("{{first_name}}")] },
    });
  });

  it("searches and filters by category", async () => {
    const member = await createUser();
    const context = contextFor(member);
    await createTemplate(context, {
      name: "Summer party",
      subject: "Join us",
      bodyHtml: "<p>x</p>",
      category: "Events",
    });
    await createTemplate(context, {
      name: "Thank you",
      subject: "Danke für die Spende",
      bodyHtml: "<p>x</p>",
      category: "Donors",
    });
    await createTemplate(context, { name: "Other", subject: "x", bodyHtml: "<p>x</p>" });
    expect(
      (await listTemplates(context, { ...listQuery, q: "party" })).items.map((item) => item.name),
    ).toEqual(["Summer party"]);
    expect(
      (await listTemplates(context, { ...listQuery, q: "fur spende" })).items.map((item) => item.name),
    ).toEqual(["Thank you"]);
    expect((await listTemplates(context, { ...listQuery, category: "Donors" })).total).toBe(1);
    expect(await templateCategories(context)).toEqual({ categories: ["Donors", "Events"] });
  });

  it("previews with a readable contact or example values", async () => {
    const member = await createUser({ name: "Grace Okafor", email: "grace@example.org" });
    await getDb().insert(settings).values({ key: "emailSignatureHtml", value: "<p>-- {{sender.name}}</p>" });
    const contact = await insertContact({
      firstName: "Ada",
      lastName: "Moreno",
      email: "ada@example.org",
      ownerId: member.id,
    });
    const input = {
      subject: "Hello {{contact.firstName}}",
      bodyHtml: "<p>Dear {{contact.name}}, {{nope}}</p>",
      includeSignature: true,
    };
    const preview = await previewEmail(contextFor(member), { ...input, contactId: contact.id });
    expect(preview).toMatchObject({
      subject: "Hello Ada",
      html: "<p>Dear Ada Moreno, {{nope}}</p><p>-- Grace Okafor</p>",
      unknownFields: ["nope"],
      sample: false,
    });
    expect(preview.text).toBe("Dear Ada Moreno, {{nope}}\n\n-- Grace Okafor");
    // The contact's real unsubscribe link is never handed out: it would unsubscribe them.
    const viewer = await createUser({ role: "viewer" });
    await getDb()
      .insert(objectGrants)
      .values({
        entityType: "contact",
        entityId: contact.id,
        principalId: viewer.id,
        principalType: "user",
        level: "read",
      });
    const link = await previewEmail(contextFor(viewer), {
      subject: "Hello",
      bodyHtml: '<p><a href="{{unsubscribe.url}}">Unsubscribe</a></p>',
      contactId: contact.id,
    });
    expect(link.sample).toBe(false);
    expect(link.html).toContain("token=example");
    const sample = await previewEmail(contextFor(member), {
      subject: input.subject,
      bodyHtml: input.bodyHtml,
    });
    expect(sample).toMatchObject({ subject: "Hello Ada", sample: true });

    const outsider = await createUser();
    await expect(
      previewEmail(contextFor(outsider), { ...input, contactId: contact.id }),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});
