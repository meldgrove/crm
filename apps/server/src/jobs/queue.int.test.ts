import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { outboundMessages } from "../db/schema";
import { queueMessage } from "../email/outbox";
import { drainJobs, pendingJobs, resetDatabase, setSystemEmail } from "../test/helpers";

describe("job queue", () => {
  beforeEach(resetDatabase);

  it("adds jobs only when the transaction commits", async () => {
    const db = getDb();
    await db
      .transaction(async (tx) => {
        await queueMessage(tx, {
          kind: "test",
          to: { email: "rolled@example.org" },
          subject: "S",
          html: "<p>H</p>",
          text: "H",
        });
        throw new Error("roll back");
      })
      .catch(() => undefined);
    expect(await pendingJobs("email.send-outbound")).toEqual([]);

    const id = await queueMessage(db, {
      kind: "test",
      to: { email: "kept@example.org" },
      subject: "S",
      html: "<p>H</p>",
      text: "H",
    });
    expect(await pendingJobs("email.send-outbound")).toEqual([{ messageId: id }]);
  });

  it("drains pending jobs by running their handlers", async () => {
    await setSystemEmail();
    const db = getDb();
    const id = await queueMessage(db, {
      kind: "test",
      to: { email: "drain@example.org" },
      subject: "Drain",
      html: "<p>H</p>",
      text: "H",
    });
    await drainJobs(["email.send-outbound"]);
    expect(await pendingJobs("email.send-outbound")).toEqual([]);
    const [row] = await db.select().from(outboundMessages);
    expect(row).toMatchObject({ id, status: "sent" });
  });
});
