import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

// The client and callback path are fixed. Contact-only grants stay contact-only. Pin both installations
// as well, so moving either endpoint cannot transfer an approval.
const origins = () => ({
  followUps: boolean("follow_ups").notNull().default(false),
  hubOrigin: text("hub_origin").notNull(),
  crmOrigin: text("crm_origin").notNull(),
});

export const hubRequests = pgTable(
  "hub_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...origins(),
    state: text("state").notNull(),
    challenge: text("challenge").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("idx_hub_requests_expiry").on(table.expiresAt)],
);

// One grant per approval. Until first exchange expiresAt limits the code;
// afterwards it limits the entire grant, including every refresh.
export const hubGrants = pgTable(
  "hub_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...origins(),
    challenge: text("challenge").notNull(),
    codeHash: text("code_hash").notNull().unique(),
    accessHash: text("access_hash").unique(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    refreshHash: text("refresh_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_hub_grants_user").on(table.userId),
    index("idx_hub_grants_expiry").on(table.expiresAt),
  ],
);

// Keep hashes, including spent tokens, until the grant expires. Replaying a
// rotated refresh token revokes only the grant that issued it.
export const hubRefreshTokens = pgTable(
  "hub_refresh_tokens",
  {
    hash: text("hash").primaryKey(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => hubGrants.id, { onDelete: "cascade" }),
  },
  (table) => [index("idx_hub_refresh_grant").on(table.grantId)],
);
