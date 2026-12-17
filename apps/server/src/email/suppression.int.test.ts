import { beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import {
  activities,
  contacts,
  emailSuppressions,
  settings,
  webhookDeliveries,
  webhookSubscriptions,
} from "../db/schema";
import { addressHash, encryptSecret } from "../core/crypto";
import { createUser, request, resetDatabase, signIn } from "../test/helpers";
import { insertContact, rawRequest } from "./test-support";
import { isSuppressed, suppress, suppressionReason, suppressionsFor, unsuppress } from "./suppression";
import { unsubscribeLink } from "./unsubscribe";

async function contactRow(id: string) {
  const [row] = await getDb().select().from(contacts).where(eq(contacts.id, id));
  return row!;
}

describe("suppression", () => {
  beforeEach(resetDatabase);

  it("suppresses an address and marks every active contact with it", async () => {
    const primary = await insertContact({ email: "ada@example.org" });
    const additional = await insertContact({
      firstName: "Second",
      email: "other@example.org",
      additionalEmails: ["ada@example.org"],
    });
    const deleted = await insertContact({
      firstName: "Gone",
      email: "ada@example.org",
      deletedAt: new Date(),
    });
    const unrelated = await insertContact({ firstName: "Grace", email: "grace@example.org" });

    const result = await suppress(getDb(), {
      email: " Ada@Example.org ",
      reason: "unsubscribed",
      source: "test",
    });
    expect(result).toMatchObject({ created: true, reason: "unsubscribed" });
    expect(result.contactIds.sort()).toEqual([primary.id, additional.id].sort());
    expect(await isSuppressed(getDb(), "ADA@example.org")).toBe(true);
    expect(await isSuppressed(getDb(), "grace@example.org")).toBe(false);
    const marked = await contactRow(primary.id);
    expect(marked).toMatchObject({ emailStatus: "unsubscribed", version: 2 });
    expect(marked.emailStatusChangedAt).toBeInstanceOf(Date);
    expect((await contactRow(additional.id)).emailStatus).toBe("unsubscribed");
    expect((await contactRow(deleted.id)).emailStatus).toBe("active");
    expect((await contactRow(unrelated.id)).emailStatus).toBe("active");
    const timeline = await getDb()
      .select()
      .from(activities)
      .where(and(eq(activities.entityId, primary.id), eq(activities.type, "system")));
    expect(timeline.map((entry) => entry.title)).toEqual(["Email address suppressed"]);
    const [row] = await getDb().select().from(emailSuppressions);
    expect(row).toMatchObject({
      addressHash: addressHash("ada@example.org"),
      email: "ada@example.org",
      source: "test",
    });
  });

  it("announces the contacts whose status changes", async () => {
    const db = getDb();
    await db.insert(webhookSubscriptions).values({
      name: "Contacts",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["contact.updated"],
    });
    const contact = await insertContact({ email: "ada@example.org" });
    await insertContact({ firstName: "Gone", email: "ada@example.org", deletedAt: new Date() });
    const sent = async () =>
      (await db.select().from(webhookDeliveries).orderBy(asc(webhookDeliveries.createdAt))).map(
        (delivery) => (delivery.payload as { data: { id: string; emailStatus: string } }).data,
      );

    await suppress(db, { email: "ada@example.org", reason: "bounced", source: "test" });
    expect(await sent()).toMatchObject([{ id: contact.id, emailStatus: "bounced", version: 2 }]);
    // The same again changes nothing.
    await suppress(db, { email: "ada@example.org", reason: "unsubscribed", source: "test" });
    expect(await sent()).toHaveLength(1);
    await unsuppress(db, { email: "ada@example.org" });
    expect(await sent()).toMatchObject([
      { emailStatus: "bounced" },
      { id: contact.id, emailStatus: "active", version: 3 },
    ]);
  });

  it("lets a stronger reason replace a weaker one, never the reverse", async () => {
    const contact = await insertContact({ email: "ada@example.org" });
    await suppress(getDb(), { email: "ada@example.org", reason: "manual", source: "admin" });
    await suppress(getDb(), { email: "ada@example.org", reason: "bounced", source: "delivery_event" });
    const again = await suppress(getDb(), {
      email: "ada@example.org",
      reason: "unsubscribed",
      source: "link",
    });
    expect(again).toMatchObject({ created: false, reason: "bounced", contactIds: [] });
    expect(await suppressionReason(getDb(), "ada@example.org")).toBe("bounced");
    expect((await contactRow(contact.id)).emailStatus).toBe("bounced");
    expect(await suppressionsFor(getDb(), ["Ada@example.org", "grace@example.org"])).toEqual(
      new Map([["ada@example.org", "bounced"]]),
    );
  });

  it("unsuppresses and makes contacts active again", async () => {
    const contact = await insertContact({ email: "ada@example.org" });
    await suppress(getDb(), { email: "ada@example.org", reason: "complained", source: "test" });
    expect(await unsuppress(getDb(), { addressHash: addressHash("ada@example.org") })).toBe(true);
    expect(await isSuppressed(getDb(), "ada@example.org")).toBe(false);
    expect((await contactRow(contact.id)).emailStatus).toBe("active");
    expect(await unsuppress(getDb(), { email: "ada@example.org" })).toBe(false);
  });

  it("has an admin API", async () => {
    await insertContact({ email: "ada@example.org" });
    await createUser({ role: "admin", email: "admin@example.org", password: "long-enough-password" });
    const cookie = await signIn("admin@example.org", "long-enough-password");
    const added = await request("POST", "/api/v1/suppressions", {
      cookie,
      body: { email: "Ada@example.org" },
    });
    expect(added.body).toMatchObject({ email: "ada@example.org", reason: "manual", source: "admin" });
    await request("POST", "/api/v1/suppressions", {
      cookie,
      body: { email: "grace@example.org", reason: "bounced" },
    });
    const list = await request("GET", "/api/v1/suppressions?q=ADA", { cookie });
    expect(list.body.items.map((item: { email: string }) => item.email)).toEqual(["ada@example.org"]);
    const bounced = await request("GET", "/api/v1/suppressions?reason=bounced", { cookie });
    expect(bounced.body.total).toBe(1);
    const removed = await request("DELETE", `/api/v1/suppressions/${added.body.addressHash}`, { cookie });
    expect(removed.status).toBe(200);
    expect(
      (await request("DELETE", `/api/v1/suppressions/${added.body.addressHash}`, { cookie })).status,
    ).toBe(404);

    await createUser({ email: "member@example.org", password: "long-enough-password" });
    const member = await signIn("member@example.org", "long-enough-password");
    expect((await request("GET", "/api/v1/suppressions", { cookie: member })).status).toBe(403);
  });
});

describe("unsubscribe pages", () => {
  beforeEach(resetDatabase);

  it("asks on GET without changing anything, unsubscribes on POST", async () => {
    await getDb().insert(settings).values({ key: "organizationName", value: "Example Association" });
    const contact = await insertContact({ email: "ada@example.org" });
    const link = unsubscribeLink({ email: "ada@example.org", contactId: contact.id });
    const path = link.url.replace("http://localhost:3000", "");
    const page = await rawRequest("GET", path);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Do you want to stop receiving emails from Example Association");
    expect(page.text).toContain('<form method="post" action="/public/unsubscribe">');
    expect(page.text).not.toContain("ada@example.org");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await isSuppressed(getDb(), "ada@example.org")).toBe(false);
    // Only http(s) addresses reach the page.
    await getDb().insert(settings).values({ key: "privacyPolicyUrl", value: "javascript:alert(1)" });
    expect((await rawRequest("GET", path)).text).not.toContain("javascript:");

    const token = new URL(link.url).searchParams.get("token")!;
    const done = await rawRequest("POST", "/public/unsubscribe", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, lang: "en" }).toString(),
    });
    expect(done.status).toBe(200);
    expect(done.text).toContain("You&#39;re unsubscribed");
    expect(await suppressionReason(getDb(), "ada@example.org")).toBe("unsubscribed");
    expect((await contactRow(contact.id)).emailStatus).toBe("unsubscribed");
  });

  it("supports one-click unsubscribe (RFC 8058) and German", async () => {
    const link = unsubscribeLink({ email: "grace@example.org", locale: "de" });
    const done = await rawRequest("POST", link.url.replace("http://localhost:3000", ""), {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(done.status).toBe(200);
    expect(done.text).toContain("Du bist abgemeldet");
    expect(await isSuppressed(getDb(), "grace@example.org")).toBe(true);
    // Only the hash is known: the address is not stored.
    const [row] = await getDb().select().from(emailSuppressions);
    expect(row!.email).toBeNull();
  });

  it("shows a neutral message for invalid tokens", async () => {
    const page = await rawRequest("GET", "/public/unsubscribe?token=forged.token", {
      headers: { "accept-language": "de-DE,de;q=0.9" },
    });
    expect(page.status).toBe(400);
    expect(page.text).toContain("Dieser Link funktioniert nicht");
    const post = await rawRequest("POST", "/public/unsubscribe", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "token=forged",
    });
    expect(post.status).toBe(400);
    expect(await getDb().select().from(emailSuppressions)).toEqual([]);
  });
});
