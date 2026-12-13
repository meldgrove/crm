import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, contacts, customFieldDefinitions, organizations, users } from "../../db/schema";
import { audit } from "../../core/audit";
import { resetConfigForTests } from "../../config";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  runTask,
  signIn,
} from "../../test/helpers";
import { deleteAuditEntriesOlderThan } from "./tasks";

const PASSWORD = "correct-horse-battery";

async function adminSession() {
  const user = await createUser({ role: "superadmin", password: PASSWORD, name: "Alma Admin" });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("audit log", () => {
  beforeEach(resetDatabase);

  it("lists entries newest first with filters and current actor names", async () => {
    const { user, cookie } = await adminSession();
    const person = await createUser({ name: "Pia" });
    const key = await createApiKey({ name: "Import bot" });
    const db = getDb();
    await audit(db, contextFor(person), { action: "create", entityType: "contact", entityId: person.id });
    await audit(db, contextFor(key.principal), {
      action: "update",
      entityType: "deal",
      changes: { title: ["a", "b"] },
    });
    await audit(db, contextFor(user), {
      category: "security",
      action: "user.role_changed",
      entityType: "user",
      entityId: person.id,
      subjectUserId: person.id,
      changes: { role: ["member", "manager"] },
    });
    await db.update(users).set({ name: "Pia Renamed" }).where(eq(users.id, person.id));
    await db.execute(
      sql`update audit_log set created_at = created_at - interval '3 days' where action = 'create'`,
    );

    const all = await request("GET", "/api/v1/audit", { cookie });
    expect(all.status).toBe(200);
    // The admin's own sign-in is in the log too.
    expect(all.body.items.map((entry: { action: string }) => entry.action)).toEqual([
      "user.role_changed",
      "update",
      "sign_in",
      "create",
    ]);
    const create = all.body.items.at(-1);
    expect(create.actor).toEqual({ kind: "user", id: person.id, label: "Pia Renamed" });
    expect(all.body.items[1].actor).toMatchObject({ kind: "api_key", label: "Import bot" });
    expect(all.body.items[0]).toMatchObject({
      category: "security",
      subjectUser: { id: person.id, name: "Pia Renamed" },
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    });

    const query = async (params: string) =>
      (await request("GET", `/api/v1/audit?${params}`, { cookie })).body.items.map(
        (entry: { action: string }) => entry.action,
      );
    expect(await query("category=security")).toEqual(["user.role_changed", "sign_in"]);
    expect(await query("action=user.")).toEqual(["user.role_changed"]);
    expect(await query("action=update")).toEqual(["update"]);
    expect(await query("entityType=deal")).toEqual(["update"]);
    expect(await query(`entityId=${person.id}`)).toEqual(["user.role_changed", "create"]);
    expect(await query(`actorId=${key.principal.id}`)).toEqual(["update"]);
    expect(await query(`subjectUserId=${person.id}`)).toEqual(["user.role_changed"]);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    expect(await query(`to=${encodeURIComponent(yesterday)}`)).toEqual(["create"]);
    expect(await query(`from=${encodeURIComponent(yesterday)}`)).toHaveLength(3);
    const paged = await request("GET", "/api/v1/audit?pageSize=1&page=2", { cookie });
    expect(paged.body).toMatchObject({ total: 4, page: 2, pageSize: 1 });
    expect(paged.body.items[0].action).toBe("update");
    expect((await request("GET", "/api/v1/audit?from=yesterday", { cookie })).status).toBe(422);

    const member = await createUser({ role: "manager", password: PASSWORD });
    const memberCookie = await signIn(member.email, PASSWORD);
    expect((await request("GET", "/api/v1/audit", { cookie: memberCookie })).status).toBe(403);
  });

  it("shows entries of 0.2.3: only a webhook's server, and what came from the environment", async () => {
    const { cookie } = await adminSession();
    const base = { category: "security", entityType: "webhook", actorKind: "user" };
    await getDb()
      .insert(auditLog)
      .values([
        {
          ...base,
          action: "webhook.created",
          changes: { name: "Hook", url: "https://hooks.example.org/in/path-token?key=path-token" },
        },
        {
          ...base,
          action: "webhook.updated",
          changes: { url: ["https://hooks.example.org/in/path-token", "http://10.0.0.5:8080/path-token"] },
        },
        { ...base, action: "webhook.deleted", changes: { url: "v1:path-token" } },
        {
          action: "system_email.imported",
          category: "security",
          entityType: "system_email",
          actorKind: "environment",
          actorLabel: "SMTP_URL, MAIL_FROM",
          changes: { smtpUrl: "(set)", from: "crm@example.org" },
        },
        {
          action: "create",
          entityType: "organization",
          actorKind: "user",
          changes: { url: "example.org/a" },
        },
      ]);
    const { items } = (await request("GET", "/api/v1/audit", { cookie })).body as {
      items: { action: string; changes: unknown; actor: unknown }[];
    };
    const entry = (action: string) => items.find((item) => item.action === action)!;
    expect(entry("webhook.created").changes).toEqual({ name: "Hook", url: "https://hooks.example.org" });
    expect(entry("webhook.updated").changes).toEqual({
      url: ["https://hooks.example.org", "http://10.0.0.5:8080"],
    });
    expect(entry("webhook.deleted").changes).toEqual({ url: null });
    expect(JSON.stringify(items)).not.toContain("path-token");
    expect(entry("system_email.imported")).toMatchObject({
      actor: { kind: "environment", label: "SMTP_URL, MAIL_FROM" },
      changes: { smtpUrl: "(set)", from: "crm@example.org" },
    });
    expect(entry("create").changes).toEqual({ url: "example.org/a" });
  });

  it("formats record history with labels, options and resolved references", async () => {
    const { user, cookie } = await adminSession();
    const db = getDb();
    const owner = await createUser({ name: "Olga Owner" });
    const team = await createTeam("North");
    const [contact] = await db.insert(contacts).values({ firstName: "Cora" }).returning();
    const [gone] = await db
      .insert(organizations)
      .values({ name: "Gone Inc", deletedAt: new Date() })
      .returning();
    await db.insert(customFieldDefinitions).values([
      {
        entityType: "contact",
        key: "interest",
        label: "Interest",
        type: "select",
        options: [
          { value: "garden", label: "Gardening", color: "green", archived: false },
          { value: "books", label: "Reading", color: "blue", archived: true },
        ],
      },
      { entityType: "contact", key: "visits", label: "Visits", type: "number", isArchived: true },
    ]);
    const ctx = contextFor(user);
    const base = { entityType: "contact", entityId: contact!.id } as const;
    await audit(db, ctx, {
      ...base,
      action: "create",
      changes: {
        firstName: "Cora",
        tags: ["donor"],
        searchText: "cora",
        version: 1,
        customFields: { interest: "garden" },
      },
    });
    await audit(db, ctx, {
      ...base,
      action: "update",
      changes: {
        firstName: ["Cora", "Corinna"],
        notes: [null, `<p>${"long ".repeat(100)}</p>`],
        ownerId: [null, owner.id],
        teamId: [null, team.id],
        emailStatus: ["active", "unsubscribed"],
        birthday: [null, "1990-04-01"],
        searchText: ["cora", "corinna"],
        updatedByLabel: ["A", "B"],
        version: [1, 2],
        "custom.interest": ["garden", "books"],
        "custom.visits": [1, 2],
        "custom.removed": ["x", "y"],
        mysteryColumn: [1, 2],
      },
    });
    await audit(db, ctx, { ...base, action: "update", changes: { organizationIds: [[], [gone!.id]] } });
    // Security events about the record never show up in its history.
    await audit(db, ctx, {
      ...base,
      category: "security",
      action: "sharing.granted",
      changes: { level: "read" },
    });

    const response = await request("GET", `/api/v1/records/contact/${contact!.id}/history?limit=2`, {
      cookie,
    });
    expect(response.status).toBe(200);
    const [latest, update] = response.body.entries;
    expect(latest.changes).toEqual([
      {
        field: "organizationIds",
        label: "Organizations",
        fieldState: "active",
        before: { kind: "empty" },
        after: { kind: "list", items: ["Unavailable record"], more: 0 },
      },
    ]);
    const byField = Object.fromEntries(
      update.changes.map((change: { field: string }) => [change.field, change]),
    ) as Record<string, { label: string; fieldState: string; before: unknown; after: unknown }>;
    expect(Object.keys(byField).sort()).toEqual(
      [
        "birthday",
        "custom.interest",
        "custom.removed",
        "custom.visits",
        "emailStatus",
        "firstName",
        "notes",
        "ownerId",
        "teamId",
      ].sort(),
    );
    expect(byField.firstName).toMatchObject({
      label: "First name",
      after: { kind: "text", text: "Corinna" },
    });
    expect(byField.notes!.after).toMatchObject({ kind: "text", truncated: true });
    expect((byField.notes!.after as { text: string }).text).not.toContain("<p>");
    expect(byField.ownerId!.after).toEqual({
      kind: "ref",
      entityType: "user",
      id: owner.id,
      label: "Olga Owner",
    });
    expect(byField.teamId!.after).toMatchObject({ kind: "ref", label: "North" });
    expect(byField.emailStatus).toMatchObject({
      before: { text: "Active" },
      after: { text: "Unsubscribed" },
    });
    expect(byField.birthday!.after).toEqual({ kind: "date", value: "1990-04-01" });
    expect(byField["custom.interest"]).toMatchObject({
      label: "Interest",
      before: { text: "Gardening" },
      after: { text: "Reading" },
    });
    expect(byField["custom.visits"]).toMatchObject({
      fieldState: "archived",
      after: { kind: "number", value: 2 },
    });
    expect(byField["custom.removed"]).toMatchObject({ fieldState: "removed", after: { kind: "hidden" } });
    expect(update.actor).toMatchObject({ kind: "user", label: "Alma Admin" });

    expect(response.body.nextCursor).toEqual(expect.any(String));
    const older = await request(
      "GET",
      `/api/v1/records/contact/${contact!.id}/history?limit=2&cursor=${response.body.nextCursor}`,
      { cookie },
    );
    expect(older.body.nextCursor).toBeNull();
    expect(older.body.entries).toHaveLength(1);
    expect(older.body.entries[0]).toMatchObject({ action: "create" });
    expect(older.body.entries[0].changes.map((change: { field: string }) => change.field).sort()).toEqual([
      "custom.interest",
      "firstName",
      "tags",
    ]);
    expect(
      (await request("GET", `/api/v1/records/contact/${contact!.id}/history?cursor=bogus`, { cookie }))
        .status,
    ).toBe(400);

    // German labels follow the reader's language.
    await request("PATCH", "/api/v1/me", { cookie, body: { preferences: { locale: "de" } } });
    const german = await request("GET", `/api/v1/records/contact/${contact!.id}/history?limit=1`, { cookie });
    expect(german.body.entries[0].changes[0]).toMatchObject({
      label: "Organisationen",
      after: { items: ["Nicht verfügbarer Datensatz"] },
    });

    const member = await createUser({ role: "member", password: PASSWORD });
    const memberCookie = await signIn(member.email, PASSWORD);
    expect(
      (await request("GET", `/api/v1/records/contact/${contact!.id}/history`, { cookie: memberCookie }))
        .status,
    ).toBe(403);
  });

  it("deletes entries older than the retention period, only when configured", async () => {
    const db = getDb();
    const user = await createUser();
    await audit(db, contextFor(user), { action: "old", entityType: "contact" });
    await audit(db, contextFor(user), { action: "new", entityType: "contact" });
    await db.execute(sql`update audit_log set created_at = now() - interval '40 days' where action = 'old'`);

    await runTask("audit.retention", {});
    expect(await db.select().from(auditLog)).toHaveLength(2);

    process.env.AUDIT_LOG_RETENTION_DAYS = "30";
    resetConfigForTests();
    try {
      await runTask("audit.retention", {});
    } finally {
      delete process.env.AUDIT_LOG_RETENTION_DAYS;
      resetConfigForTests();
    }
    expect((await db.select().from(auditLog)).map((row) => row.action)).toEqual(["new"]);
    expect(await deleteAuditEntriesOlderThan(db, 1)).toBe(0);
  });
});
