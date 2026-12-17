import type { PoolClient } from "pg";
import { beforeEach, expect, it, vi } from "vitest";
import { resetConfigForTests } from "../../config";
import { closeDb, getDb, getPool } from "../../db/client";
import { emailAccounts, inboundMessages } from "../../db/schema";
import { updateAccount } from "../../modules/email-accounts/service";
import { contextFor, createUser, resetDatabase } from "../../test/helpers";
import { insertAccount, jobsOf } from "../test-support";
import { pollImapAccount, type ImapSession, type PollResult } from "./imap";
import { storeInbound } from "./receive";

beforeEach(resetDatabase);

const enabled = { imapEnabled: true, imapHost: "imap.example.org", imapUser: "log", imapMailbox: "INBOX" };
const raw = Buffer.from("From: ada@example.org\r\nSubject: Hello\r\n\r\nHello");

function mailbox(overrides: Partial<ImapSession> = {}): ImapSession {
  return {
    open: async () => ({ uidValidity: "1", uidNext: 3, exists: 1 }),
    newUids: async (after) => (after === null || after < 2 ? [2] : []),
    size: async () => raw.length,
    source: async () => raw,
    markSeen: async () => {},
    close: async () => {},
    ...overrides,
  };
}

it("can read a disabled account and store a whole poll with a pool of one", async () => {
  await closeDb();
  vi.stubEnv("DATABASE_POOL_SIZE", "1");
  resetConfigForTests();
  try {
    expect(getPool().options.max).toBe(1);
    const { account } = await insertAccount(enabled);
    const disabled = await insertAccount({ isDefault: false });
    expect(await pollImapAccount(disabled.account.id)).toEqual({ stored: 0, skipped: "disabled" });
    expect(await pollImapAccount(account.id, async () => mailbox())).toEqual({ stored: 1 });
    expect(await jobsOf("email.process-inbound")).toHaveLength(1);
  } finally {
    await closeDb();
    vi.unstubAllEnvs();
    resetConfigForTests();
  }
});

it("keeps the lock during IMAP and reports a lost database connection after releasing it", async () => {
  const { account } = await insertAccount(enabled);
  let held: PoolClient;
  getPool().once("acquire", (client) => {
    held = client;
  });
  let competing: PollResult | undefined;
  const result = await pollImapAccount(account.id, async () => {
    competing = await pollImapAccount(account.id, async () => mailbox());
    await held.end();
    return mailbox();
  });
  expect(competing).toEqual({ stored: 0, skipped: "locked" });
  expect(result).toMatchObject({ stored: 0, error: expect.any(String) });
  expect(result.error).not.toContain("Failed query");
  expect(await getDb().select().from(emailAccounts)).toMatchObject([{ lastInboundError: result.error }]);
  expect(await pollImapAccount(account.id, async () => mailbox())).toEqual({ stored: 1 });
});

it.each([{ imapHost: "other.example.org" }, { imapUser: "other" }, { imapMailbox: "Other" }])(
  "resets the cursor on %o and rolls back an old poll before flagging mail",
  async (change) => {
    const ctx = contextFor(await createUser({ role: "superadmin" }));
    const { account } = await insertAccount({ ...enabled, imapUidValidity: "1", imapLastUid: 50 });
    await updateAccount(ctx, account.id, { imapMailbox: "INBOX", name: "New name" });
    const markSeen = vi.fn();
    const old = mailbox({
      newUids: async (position) => (position === 50 ? [51] : []),
      source: async () => {
        await updateAccount(ctx, account.id, change);
        return raw;
      },
      markSeen,
    });
    await pollImapAccount(account.id, async () => old);
    expect(markSeen).not.toHaveBeenCalled();
    expect(await jobsOf("email.process-inbound")).toHaveLength(0);
    expect(await getDb().select().from(inboundMessages)).toHaveLength(0);
    expect(await getDb().select().from(emailAccounts)).toMatchObject([
      {
        ...change,
        imapUidValidity: null,
        imapLastUid: null,
        imapLastPolledAt: null,
        lastInboundError: null,
      },
    ]);
    // The new mailbox happens to reuse the old UIDVALIDITY, with a much lower UID.
    expect(await pollImapAccount(account.id, async () => mailbox())).toEqual({ stored: 1 });
    expect(await pollImapAccount(account.id, async () => mailbox())).toEqual({ stored: 0 });
    expect(await jobsOf("email.process-inbound")).toHaveLength(1);
  },
);

it("does not restore the old position when a poll with no messages finishes after a change", async () => {
  const ctx = contextFor(await createUser({ role: "superadmin" }));
  const { account } = await insertAccount(enabled);
  await pollImapAccount(account.id, async () =>
    mailbox({
      newUids: async () => {
        await updateAccount(ctx, account.id, { imapMailbox: "Other" });
        return [];
      },
    }),
  );
  expect(await getDb().select().from(emailAccounts)).toMatchObject([
    {
      imapMailbox: "Other",
      imapUidValidity: null,
      imapLastUid: null,
      imapLastPolledAt: null,
      lastInboundError: null,
    },
  ]);
});

it("queues a no-ID message only once when first sync repeats it after a failed flag", async () => {
  const { account } = await insertAccount(enabled);
  const interrupted = mailbox({
    newUids: async () => [2, 3],
    markSeen: async () => {
      throw new Error("Connection lost");
    },
    source: async (uid) => {
      if (uid === 3) throw new Error("Connection lost");
      return raw;
    },
  });
  expect(await pollImapAccount(account.id, async () => interrupted)).toEqual({
    stored: 1,
    error: "Connection lost",
  });
  expect(await pollImapAccount(account.id, async () => mailbox())).toEqual({ stored: 1 });
  expect(await jobsOf("email.process-inbound")).toHaveLength(1);
  expect(await getDb().select().from(inboundMessages)).toHaveLength(1);

  // Identical webhook deliveries without a Message-ID are still separate messages.
  for (let i = 0; i < 2; i++) {
    await getDb().transaction((tx) => storeInbound(tx, { accountId: account.id, raw, source: "webhook" }));
  }
  expect(await jobsOf("email.process-inbound")).toHaveLength(3);
});
