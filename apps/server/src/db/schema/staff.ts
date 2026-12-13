import { sql } from "drizzle-orm";
import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Role, TeamRole } from "@crm/shared/roles";
import { users } from "./auth";
import { userRole } from "./enums";

export type Membership = { teamId: string; role: TeamRole };
export type StaffPolicy =
  | { mode: "migration" }
  | ({ issuer: string; clientId: string; maxAgeSeconds: number } & (
      | { mode: "local" }
      | {
          mode: "groups";
          claim: string;
          roles: { group: string; role: Role }[];
          teams: (Membership & { group: string })[];
        }
    ));

// No active policy on a fresh install. Only the upgrade migration can
// preserve the old credential path. Older revisions support audited rollback.
export const staffPolicies = pgTable(
  "staff_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    previousId: uuid("previous_id"),
    policy: jsonb("policy").$type<StaffPolicy>().notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("staff_active_policy")
      .on(t.active)
      .where(sql`${t.active} = true`),
  ],
);

// An issuer and client belong to the immutable revision. Team and role
// snapshots never overwrite the account's locally assigned permissions.
export const staffLinks = pgTable(
  "staff_links",
  {
    revision: uuid("revision")
      .notNull()
      .references(() => staffPolicies.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    subject: text("subject").notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    /** Explicit designation for this reviewed local mapping only. */
    superadmin: boolean("superadmin").notNull().default(false),
    directoryRole: userRole("directory_role"),
    memberships: jsonb("memberships").$type<Membership[]>(),
  },
  (t) => [
    primaryKey({ columns: [t.revision, t.userId] }),
    uniqueIndex("staff_unique_subject").on(t.revision, t.subject),
  ],
);
