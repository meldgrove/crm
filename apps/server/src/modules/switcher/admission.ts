import { and, eq, gt } from "drizzle-orm";
import { getDb } from "../../db/client";
import { sessions, users } from "../../db/schema";
import { loadUserPrincipal, hasPasswordAccount } from "../../auth/resolve";
import { getSetting } from "../../core/settings";

// Apply the same active policy, account, directory freshness, membership
// and two-factor gates as a direct sign-in. No access is inferred from email.
export async function admitted(sessionId: string) {
  const db = getDb();
  const [row] = await db
    .select({
      userId: sessions.userId,
      revision: sessions.staffRevision,
      twoFactor: users.twoFactorEnabled,
      password: hasPasswordAccount,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), eq(users.isActive, true), gt(sessions.expiresAt, new Date())));
  if (!row) return false;
  const user = await loadUserPrincipal(db, row.userId, sessionId, row.revision);
  return (
    !!user && !!(user.oidc || row.twoFactor || !row.password || !(await getSetting(db, "requireTwoFactor")))
  );
}
