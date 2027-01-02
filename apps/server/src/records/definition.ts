import type { SQL, SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { FieldKind } from "@crm/shared/api/records";
import type { FieldOption } from "@crm/shared/custom-fields";
import type { RecordType, ShareableType } from "@crm/shared/entities";
import type { ApiScope } from "@crm/shared/roles";
import type { Principal } from "../auth/principal";
import type { DbOrTx } from "../db/client";

/**
 * What the record platform needs to know about a record type: its table,
 * its core fields and how SQL reads them. Lists, filters, sorting, exports,
 * saved views, field catalogs, field permissions and segments all work from
 * this description. See AGENTS.md → "Records" for adding a type.
 */

/** Per-request values that SQL fragments may depend on. */
export type SqlEnv = {
  principal: Principal;
  /** IANA time zone of the organization: calendar days in date filters. */
  timeZone: string;
  /** Default currency code of the organization. */
  currency: string;
};

/** The columns every record table has (see db/schema/columns.ts). */
export type RecordTable = {
  id: AnyPgColumn;
  ownerId: AnyPgColumn;
  teamId: AnyPgColumn;
  version: AnyPgColumn;
  deletedAt: AnyPgColumn;
  searchText: AnyPgColumn;
  createdAt: AnyPgColumn;
  updatedAt: AnyPgColumn;
  createdByKind: AnyPgColumn;
  createdById: AnyPgColumn;
  createdByLabel: AnyPgColumn;
  updatedByKind: AnyPgColumn;
  updatedById: AnyPgColumn;
  updatedByLabel: AnyPgColumn;
  customFields?: AnyPgColumn;
};

type FieldBase = {
  /** camelCase key; also the key of field permissions and saved view columns. */
  key: string;
  label: string;
  description?: string;
  /** Part of the create/update API, so field permissions can restrict it. Default false. */
  input?: boolean;
  /** Can be edited in a list cell (implies `input`). Default false. */
  editable?: boolean;
  required?: boolean;
  /** Shown as a list column by default. */
  defaultVisible?: boolean;
  /** The record's name or title: always returned, shown first. One per type. */
  primary?: boolean;
  /** Default true. */
  filterable?: boolean;
  /** Default: true for every kind except textarea, multi_select, tags and text_list. */
  sortable?: boolean;
};

/**
 * A field read by one SQL expression, typed by kind:
 * text kinds and select → text; number/currency → numeric; date → date;
 * datetime → timestamptz; boolean → boolean; tags/text_list → text[].
 */
export type ScalarFieldDefinition = FieldBase & {
  kind: Exclude<FieldKind, "user" | "team" | "actor" | "relation" | "multi_select">;
  sql: SQLWrapper;
  /** Options of a select field (core enums). */
  options?: FieldOption[];
  /** Options read from the database (e.g. pipeline stages); `loadFieldSet` resolves them. */
  loadOptions?: (db: DbOrTx) => Promise<FieldOption[]>;
  /** Currency fields: the field key holding the currency code, or a fixed code. */
  currency?: string;
  /** Sort by these expressions instead of `sql`. */
  sortSql?: SQL[];
  /**
   * The database guarantees a value (a check or not null), so the sort needs
   * no rule for empty ones and one index serves both directions.
   */
  neverNull?: boolean;
};

/** A uuid column referencing a user (`user`) or a team (`team`). */
export type PrincipalFieldDefinition = FieldBase & { kind: "user" | "team"; sql: AnyPgColumn };

/** Who created or last changed the record (attribution columns). */
export type ActorFieldDefinition = FieldBase & {
  kind: "actor";
  actor: { kind: AnyPgColumn; id: AnyPgColumn; label: AnyPgColumn };
};

/**
 * Another record. `from` and `where` join the related records under the
 * alias `r` (a shareable table: id, owner_id, team_id, deleted_at). Only
 * related records the principal can read are shown or matched.
 */
export type RelationSpec = {
  entityType: ShareableType;
  /** e.g. sql`contact_organizations l join organizations r on r.id = l.organization_id` */
  from: SQL;
  /** e.g. sql`l.contact_id = ${contacts.id}` */
  where: SQL;
  /** The related record's name, e.g. sql`r.name`. */
  label: SQL;
  /** Which related record the value shows when several match (e.g. the primary link first). */
  orderBy?: SQL;
};
export type RelationFieldDefinition = FieldBase & { kind: "relation"; relation: RelationSpec };

export type CoreFieldDefinition =
  ScalarFieldDefinition | PrincipalFieldDefinition | ActorFieldDefinition | RelationFieldDefinition;

export type RecordTypeDefinition = {
  type: RecordType;
  table: RecordTable & PgTable;
  /** Singular and plural nouns for messages: "contact", "contacts". */
  noun: { one: string; other: string };
  scopes: { read: ApiScope; write: ApiScope };
  /** Core fields in catalog order. Exactly one is `primary`. */
  fields: CoreFieldDefinition[];
  defaultSort: { field: string; direction: "asc" | "desc" };
  /** Whether administrators can add custom fields (stored in `custom_fields`). */
  customFields: boolean;
};

/** The attribution and timestamp fields every record type has. */
export function lifecycleFields(table: RecordTable): CoreFieldDefinition[] {
  return [
    { key: "createdAt", label: "Created", kind: "datetime", sql: table.createdAt },
    { key: "updatedAt", label: "Last changed", kind: "datetime", sql: table.updatedAt },
    {
      key: "createdBy",
      label: "Created by",
      kind: "actor",
      actor: { kind: table.createdByKind, id: table.createdById, label: table.createdByLabel },
    },
    {
      key: "updatedBy",
      label: "Last changed by",
      kind: "actor",
      actor: { kind: table.updatedByKind, id: table.updatedById, label: table.updatedByLabel },
    },
  ];
}

/** `ownerId` and `teamId`: who the record belongs to (also the access rule's inputs). */
export function ownershipFields(table: RecordTable): CoreFieldDefinition[] {
  return [
    {
      key: "ownerId",
      label: "Owner",
      kind: "user",
      sql: table.ownerId,
      input: true,
      editable: true,
      defaultVisible: true,
    },
    { key: "teamId", label: "Team", kind: "team", sql: table.teamId, input: true, editable: true },
  ];
}
