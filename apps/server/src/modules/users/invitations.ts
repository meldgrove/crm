import { and, eq, isNull, ne } from "drizzle-orm";
import type { AcceptInvitation, InvitationInfo } from "@crm/shared/api/users";
import type { Db, DbOrTx } from "../../db/client";
import { accounts, invitations, users } from "../../db/schema";
import { auth } from "../../auth/auth";
import { hasPasswordAccount } from "../../auth/resolve";
import { recordSecurityEvent } from "../../auth/security-events";
import { sha256 } from "../../core/crypto";
import { getSettings } from "../../core/settings";
import { conflict, notFound } from "../../http/errors";
import { signInOptions } from "../../auth/staff";

const INVALID = "This invitation link is invalid or has expired. Ask an administrator for a new one.";

/**
 * The open, unexpired invitation of an active person for a token, or null.
 * Someone who has a password (they used "Forgot your password?") needs no
 * invitation any more: whoever still has the link must not replace it.
 */
async function findOpenInvitation(db: DbOrTx, token: string) {
  const [row] = await db
    .select({
      id: invitations.id,
      userId: invitations.userId,
      expiresAt: invitations.expiresAt,
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
      hasPassword: hasPasswordAccount,
    })
    .from(invitations)
    .innerJoin(users, eq(users.id, invitations.userId))
    .where(eq(invitations.tokenHash, sha256(token)));
  if (!row || row.acceptedAt || row.revokedAt || !row.isActive || row.hasPassword) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}

/** What the public invitation page shows. 404 for unknown, used, revoked or expired links. */
export async function getInvitationInfo(db: Db, token: string): Promise<InvitationInfo> {
  const invitation = await findOpenInvitation(db, token);
  if (!invitation) throw notFound(INVALID);
  const org = await getSettings(db);
  return {
    name: invitation.name,
    email: invitation.email,
    organizationName: org.organizationName,
    ...(await signInOptions(db)),
    expiresAt: invitation.expiresAt.toISOString(),
  };
}

/**
 * Accepts an invitation: sets the password (hashed by the authentication
 * library), verifies the email address and closes the person's invitations.
 * Returns the email address to sign in with.
 */
export async function acceptInvitation(
  db: Db,
  token: string,
  input: AcceptInvitation,
  meta: { ip: string | null; userAgent: string | null },
): Promise<{ email: string }> {
  if (!(await signInOptions(db)).passwordLogin) {
    throw conflict("Password sign-in is turned off. Sign in with single sign-on instead.");
  }
  // Hash outside the transaction: it is deliberately slow.
  const hash = await (await auth().$context).password.hash(input.password);
  return db.transaction(async (tx) => {
    if (!(await signInOptions(tx)).passwordLogin) throw conflict("Password sign-in is turned off.");
    const [locked] = await tx
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.tokenHash, sha256(token)))
      .for("update");
    if (!locked) throw notFound(INVALID);
    const invitation = await findOpenInvitation(tx, token);
    if (!invitation) throw notFound(INVALID);
    const userId = invitation.userId;

    const [credential] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
    if (credential) {
      await tx
        .update(accounts)
        .set({ password: hash, updatedAt: new Date() })
        .where(eq(accounts.id, credential.id));
    } else {
      await tx
        .insert(accounts)
        .values({ accountId: userId, providerId: "credential", userId, password: hash });
    }
    const name = input.name?.trim() || invitation.name;
    await tx
      .update(users)
      .set({ name, emailVerified: true, updatedAt: new Date() })
      .where(eq(users.id, userId));
    await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, invitation.id));
    await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.userId, userId),
          ne(invitations.id, invitation.id),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    await recordSecurityEvent(tx, {
      action: "user.invitation_accepted",
      userId,
      actor: { kind: "user", id: userId, label: name },
      changes: name === invitation.name ? {} : { name: [invitation.name, name] },
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
    });
    return { email: invitation.email };
  });
}
