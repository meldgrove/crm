import { ImapFlow } from "imapflow";
import { and, DrizzleQueryError, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getDb, getPool, schema, type Db } from "../../db/client";
import { emailAccounts, inboundMessages } from "../../db/schema";
import { decryptSecret } from "../../core/crypto";
import { logger } from "../../logger";
import type { EmailAccount } from "../transport";
import { MAX_INBOUND_BYTES } from "./mime";
import { storeInbound } from "./receive";
import { mailErrorMessage } from "../errors";

/**
 * IMAP polling of logging mailboxes. Every minute each account with
 * `imapEnabled` gets one poll job (one at a time per account: a named job
 * queue plus an advisory lock, so two workers never read the same mailbox).
 *
 * A poll reads messages with a UID above the last one stored (the first
 * poll, and a poll after the server changed UIDVALIDITY, reads the unseen
 * messages), stores each raw message with the new last UID in one
 * transaction, then flags it \Seen. A dropped connection loses nothing: the
 * next poll continues after the last stored UID.
 */
export const MAX_MESSAGES_PER_POLL = 200;

export type ImapMailbox = { uidValidity: string; uidNext: number; exists: number };

/** The IMAP operations polling needs; tests replace the real client. */
export interface ImapSession {
  open(mailbox: string): Promise<ImapMailbox>;
  /** UIDs above `after` (ascending), or of unseen messages when `after` is null. */
  newUids(after: number | null): Promise<number[]>;
  size(uid: number): Promise<number | null>;
  source(uid: number): Promise<Buffer | null>;
  markSeen(uid: number): Promise<void>;
  close(): Promise<void>;
}

export type ImapConnector = (account: EmailAccount) => Promise<ImapSession>;

/** Connects to the account's IMAP server. */
export const connectImap: ImapConnector = async (account) => {
  if (!account.imapHost) throw new Error("No IMAP server is configured");
  const security = account.imapSecurity ?? "tls";
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort ?? (security === "tls" ? 993 : 143),
    secure: security === "tls",
    doSTARTTLS: security === "starttls" ? true : security === "none" ? false : undefined,
    auth: {
      user: account.imapUser ?? "",
      pass: account.imapPasswordEncrypted ? decryptSecret(account.imapPasswordEncrypted) : "",
    },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 30_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
  });
  client.on("error", (error: unknown) => logger.warn({ accountId: account.id, err: error }, "IMAP error"));
  await client.connect();
  let release: (() => void) | null = null;
  return {
    async open(mailbox) {
      const lock = await client.getMailboxLock(mailbox);
      release = () => lock.release();
      const box = client.mailbox;
      if (!box) throw new Error("The mailbox could not be opened");
      return { uidValidity: String(box.uidValidity), uidNext: box.uidNext, exists: box.exists };
    },
    async newUids(after) {
      const found =
        after === null
          ? await client.search({ seen: false }, { uid: true })
          : await client.search({ uid: `${after + 1}:*` }, { uid: true });
      return (found || []).filter((uid) => after === null || uid > after).sort((a, b) => a - b);
    },
    async size(uid) {
      const message = await client.fetchOne(String(uid), { size: true }, { uid: true });
      return message ? (message.size ?? null) : null;
    },
    async source(uid) {
      const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
      return message ? (message.source ?? null) : null;
    },
    async markSeen(uid) {
      await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
    },
    async close() {
      release?.();
      try {
        await client.logout();
      } catch {
        client.close();
      }
    },
  };
};

export type PollResult = { stored: number; skipped?: "locked" | "disabled"; error?: string };

/** Polls one account's mailbox once. Errors are recorded on the account, not thrown. */
export async function pollImapAccount(
  accountId: string,
  connector: ImapConnector = connectImap,
): Promise<PollResult> {
  const client = await getPool().connect();
  const key = `imap-poll:${accountId}`;
  let discard = true;
  let account: EmailAccount;
  let result: PollResult;
  try {
    const locked = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock(hashtext($1)) as locked",
      [key],
    );
    if (!locked.rows[0]?.locked) {
      discard = false;
      return { stored: 0, skipped: "locked" };
    }
    try {
      // The advisory lock already occupies one connection, possibly the only one.
      const db = drizzle(client, { schema });
      const [row] = await db.select().from(emailAccounts).where(eq(emailAccounts.id, accountId));
      if (!row || !row.isActive || !row.imapEnabled || !row.imapHost) {
        return { stored: 0, skipped: "disabled" };
      }
      account = row;
      result = await poll(db, account, connector);
      if (!result.error) return result;
    } finally {
      try {
        const unlocked = await client.query<{ unlocked: boolean }>(
          "select pg_advisory_unlock(hashtext($1)) as unlocked",
          [key],
        );
        discard = !unlocked.rows[0]?.unlocked;
      } catch (error) {
        logger.warn({ accountId, err: error }, "could not release IMAP lock");
      }
    }
  } finally {
    client.release(discard);
  }

  // The held connection itself may have failed. Never replace a newer poll's result.
  await getDb()
    .update(emailAccounts)
    .set({ lastInboundError: result.error, imapLastPolledAt: new Date() })
    .where(
      and(
        currentMailbox(account),
        sql`${emailAccounts.imapLastPolledAt} is not distinct from ${account.imapLastPolledAt}`,
      ),
    );
  return result;
}

function currentMailbox(account: EmailAccount) {
  return and(
    eq(emailAccounts.id, account.id),
    eq(emailAccounts.isActive, true),
    eq(emailAccounts.imapEnabled, true),
    sql`${emailAccounts.imapHost} is not distinct from ${account.imapHost}`,
    sql`${emailAccounts.imapUser} is not distinct from ${account.imapUser}`,
    sql`${emailAccounts.imapMailbox} is not distinct from ${account.imapMailbox}`,
  );
}

async function poll(db: Db, account: EmailAccount, connector: ImapConnector): Promise<PollResult> {
  const accountId = account.id;
  let session: ImapSession | null = null;
  let stored = 0;
  try {
    session = await connector(account);
    const box = await session.open(account.imapMailbox || "INBOX");
    const sameMailbox = account.imapUidValidity === box.uidValidity;
    if (account.imapUidValidity && !sameMailbox) {
      logger.info({ accountId }, "IMAP UIDVALIDITY changed; reading unseen messages");
    }
    const lastUid = sameMailbox ? account.imapLastUid : null;
    const found = await session.newUids(lastUid);
    const uids = found.slice(0, MAX_MESSAGES_PER_POLL);
    for (const uid of uids) {
      const size = await session.size(uid);
      const raw = size !== null && size > MAX_INBOUND_BYTES ? null : await session.source(uid);
      await db.transaction(async (tx) => {
        if (raw) {
          await storeInbound(tx, { accountId, raw, source: "imap" });
        } else {
          await tx.insert(inboundMessages).values({
            accountId,
            source: "imap",
            sizeBytes: size ?? 0,
            status: "ignored",
            reason: size !== null && size > MAX_INBOUND_BYTES ? "too_large" : "no_content",
            processedAt: new Date(),
          });
        }
        // Starting fresh, the unread messages are read until none is left: no position yet.
        const saved = await tx
          .update(emailAccounts)
          .set({ imapUidValidity: box.uidValidity, imapLastUid: lastUid === null ? null : uid })
          .where(currentMailbox(account));
        if (!saved.rowCount) throw new Error("The mailbox changed during polling");
      });
      stored++;
      await session.markSeen(uid).catch((error: unknown) => {
        logger.warn({ accountId, err: error }, "could not flag IMAP message as seen");
      });
    }
    // Starting fresh and every unseen message stored: continue after the
    // newest message, whether it was stored now or read by someone before.
    const freshStart = lastUid === null && found.length <= MAX_MESSAGES_PER_POLL;
    const uidNext = Number.isFinite(box.uidNext) ? box.uidNext : 0;
    const finished = await db
      .update(emailAccounts)
      .set({
        imapLastPolledAt: new Date(),
        lastInboundError: null,
        imapUidValidity: box.uidValidity,
        ...(freshStart ? { imapLastUid: Math.max(uidNext - 1, uids.at(-1) ?? 0, 0) } : {}),
      })
      .where(currentMailbox(account));
    if (!finished.rowCount) throw new Error("The mailbox changed during polling");
    return { stored };
  } catch (error) {
    // A failed database query can include raw message data in its parameters.
    const message =
      error instanceof DrizzleQueryError
        ? "The database could not save the mailbox poll."
        : mailErrorMessage(error, "IMAP polling failed").slice(0, 300);
    logger.warn({ accountId, err: error }, "IMAP polling failed");
    return { stored, error: message };
  } finally {
    await session?.close().catch(() => undefined);
  }
}

/** Connects and opens the mailbox once (the admin's IMAP test). */
export async function testImap(
  account: EmailAccount,
  connector: ImapConnector = connectImap,
): Promise<{ messageCount: number }> {
  const session = await connector(account);
  try {
    const box = await session.open(account.imapMailbox || "INBOX");
    return { messageCount: box.exists };
  } finally {
    await session.close().catch(() => undefined);
  }
}
