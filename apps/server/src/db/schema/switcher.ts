import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sessions } from "./auth";

// Navigation only. Losing a session also drops its pending authorizations
// and both directions of consent. The data and AI grants live elsewhere.
export const switchLinks = pgTable(
  "app_switch_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["request", "review", "offer", "granted", "connected"] }).notNull(),
    origin: text("origin").notNull(),
    peer: text("peer").notNull(),
    // A digest for locating an issued code or access token, never the token.
    digest: text("digest").notNull(),
    // Encrypted verifier or access token at the caller, S256 challenge at the issuer.
    proof: text("proof"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("app_switch_session_kind").on(t.sessionId, t.kind),
    index("app_switch_digest").on(t.digest),
  ],
);
