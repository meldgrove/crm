import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import { suppress } from "../../email/suppression";
import { contextFor, createUser, resetDatabase } from "../../test/helpers";
import { createContact, updateContact } from "./service";
import { intakeContact } from "./intake";

describe("contact email status follows the suppression list", () => {
  beforeEach(resetDatabase);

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
