import { boolean, date, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { RECORD_TYPES } from "@crm/shared/entities";

// Only the current action lives here. Ownership and visibility come from the parent.
export const followUps = pgTable(
  "follow_ups",
  {
    revision: uuid("revision").primaryKey().defaultRandom(),
    entityType: text("entity_type", { enum: RECORD_TYPES }).notNull(),
    entityId: uuid("entity_id").notNull(),
    action: text("action").notNull(),
    dueDate: date("due_date").notNull(),
    remind: boolean("remind").notNull(),
    notifiedOwnerId: uuid("notified_owner_id"),
  },
  (table) => [
    unique("follow_ups_record").on(table.entityType, table.entityId),
    index("idx_follow_ups_due").on(table.dueDate).where(table.remind.getSQL()),
  ],
);
