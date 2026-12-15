import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { addressHash } from "../../core/crypto";
import { suppress, suppressAddressHash, unsuppress } from "../../email/suppression";
import { previewAudience } from "../mailings/audience";
import { contextFor, createUser, resetDatabase } from "../../test/helpers";
import { createContact, deleteContact, getContact, restoreContact, updateContact } from "./service";
import { mergeContacts } from "./merge";
import { intakeContact } from "./intake";

describe("contact email status follows the suppression list", () => {
  beforeEach(resetDatabase);

  it("applies an opt-out arriving before a concurrent contact creation commits", async () => {
    const ctx = contextFor(await createUser());
    const email = "concurrent@example.org";
    let pending: ReturnType<typeof suppress> | undefined;
    const contact = await ctx.db.transaction(async (tx) => {
      const created = await createContact(ctx, { firstName: "Ada", email }, tx);
      pending = suppress(ctx.db, { email, reason: "unsubscribed", source: "test" });
      // Wait for the second transaction to reach the address claim, then commit.
      await vi.waitFor(async () => {
        const blocked = await tx.execute(sql`
          select 1 from pg_locks where locktype = 'advisory' and not granted
            and pg_backend_pid() = any(pg_blocking_pids(pid))`);
        expect(blocked.rowCount).toBe(1);
      });
      return created;
    });
    expect((await pending)?.contactIds).toEqual([contact.id]);
    expect((await getContact(ctx, contact.id)).emailStatus).toBe("unsubscribed");
  });

  it("keeps the strongest remaining status when one address is unblocked", async () => {
    const ctx = contextFor(await createUser());
    const email = "main@example.org";
    const other = "other@example.org";
    const contact = await createContact(ctx, { firstName: "Ada", email, additionalEmails: [other] });
    await suppress(ctx.db, { email, reason: "unsubscribed", source: "test" });
    await suppress(ctx.db, { email: other, reason: "manual", source: "test" });
    await unsuppress(ctx.db, { addressHash: addressHash(other) });
    expect((await getContact(ctx, contact.id)).emailStatus).toBe("unsubscribed");
    await suppress(ctx.db, { email: other, reason: "bounced", source: "test" });
    expect((await getContact(ctx, contact.id)).emailStatus).toBe("bounced");
    await unsuppress(ctx.db, { email: other });
    expect((await getContact(ctx, contact.id)).emailStatus).toBe("unsubscribed");
    await unsuppress(ctx.db, { email });
    expect((await getContact(ctx, contact.id)).emailStatus).toBe("active");
  });

  it("refreshes the status on restore, including changes while deleted", async () => {
    const ctx = contextFor(await createUser({ role: "admin" }));
    const email = "restore@example.org";
    const { id } = await createContact(ctx, { firstName: "Ada", email });
    await deleteContact(ctx, id);
    await suppress(ctx.db, { email, reason: "unsubscribed", source: "test" });
    expect((await restoreContact(ctx, id)).emailStatus).toBe("unsubscribed");
    expect(await previewAudience(ctx.db, ctx, { kind: "contacts", contactIds: [id] })).toMatchObject({
      recipients: 0,
      suppressed: 1,
    });
    await deleteContact(ctx, id);
    await unsuppress(ctx.db, { email });
    expect((await restoreContact(ctx, id)).emailStatus).toBe("active");
  });

  it("rechecks additional addresses on create, edit and merge, including hash-only opt-outs", async () => {
    const ctx = contextFor(await createUser());
    const email = "extra@example.org";
    const hash = addressHash(email);
    await suppressAddressHash(ctx.db, { addressHash: hash, reason: "unsubscribed", source: "test" });
    const target = await createContact(ctx, {
      firstName: "Ada",
      email: "ada@example.org",
      additionalEmails: [email],
    });
    expect(target.emailStatus).toBe("unsubscribed");
    const edited = await updateContact(ctx, target.id, { version: target.version, additionalEmails: [] });
    expect(edited.emailStatus).toBe("active");
    const source = await createContact(ctx, { firstName: "Ada", email });
    const merged = await mergeContacts(ctx, { targetId: target.id, sourceId: source.id });
    expect(merged).toMatchObject({ email: target.email, emailStatus: "unsubscribed" });
    // Only the suppressed address is excluded from delivery.
    expect(await previewAudience(ctx.db, ctx, { kind: "contacts", contactIds: [target.id] })).toMatchObject({
      recipients: 1,
      suppressed: 0,
    });
    await unsuppress(ctx.db, { addressHash: hash });
    expect((await getContact(ctx, target.id)).emailStatus).toBe("active");
    await suppressAddressHash(ctx.db, { addressHash: hash, reason: "unsubscribed", source: "test" });
    expect((await getContact(ctx, target.id)).emailStatus).toBe("unsubscribed");
  });

  it("applies to new contacts, intake and changed addresses", async () => {
    const user = await createUser();
    const ctx = contextFor(user);
    await suppress(getDb(), { email: "gone@example.org", reason: "unsubscribed", source: "test" });

    const created = await createContact(ctx, {
      firstName: "Ada",
      email: "Gone@example.org",
      ownerId: user.id,
    });
    expect(created.emailStatus).toBe("unsubscribed");

    const changed = await updateContact(ctx, created.id, {
      email: "fresh@example.org",
      version: created.version,
    });
    expect(changed.emailStatus).toBe("active");

    const intake = await getDb().transaction((tx) =>
      intakeContact(
        tx,
        { email: "gone@example.org", source: "form" },
        { kind: "public_form", id: null, label: null },
      ),
    );
    expect(intake.outcome).toBe("created");
    const again = await createContact(ctx, { firstName: "Bo", email: "other@example.org", ownerId: user.id });
    const moved = await updateContact(ctx, again.id, { email: "bounce@example.org", version: again.version });
    expect(moved.emailStatus).toBe("active");
  });
});
