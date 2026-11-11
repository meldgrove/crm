import type { z } from "zod";
import type { DuplicateRule, ImportField, ImportFormat, ImportType } from "@crm/shared/api/imports";
import type { ServiceContext } from "../../core/context";
import type { DbOrTx } from "../../db/client";
import type { ResolvedField } from "../../records/fields";

/**
 * One adapter per importable record type. The import service reads the
 * cells (formats.ts), resolves references (users, teams, organizations),
 * and asks the adapter to build the type's create input, find duplicates
 * and create the record through the type's own service, so every rule of
 * the write API applies: validation, custom fields, field permissions,
 * tags, search text, audit, timeline and webhooks.
 */

/** A mappable field: the shared descriptor plus what the server needs to read it. */
export type FieldSpec = ImportField & { resolved: ResolvedField };

/** Identifies a record for duplicate checks, e.g. `email:ada@example.org`. */
export type DuplicateKey = { key: string; rule: DuplicateRule; value: string };

/** An existing record matching one of a row's duplicate keys. */
export type ExistingMatch = { key: DuplicateKey; id: string };

/** A row's values after reading its cells and resolving references: field id → value. */
export type RowValues = Map<string, unknown>;

export type FieldErrors = Record<string, string[]>;

/** The raw create input of a row (validated with the adapter's schema next), or field errors. */
export type RawInput = { ok: true; input: Record<string, unknown> } | { ok: false; errors: FieldErrors };

/**
 * Members are methods so an adapter of any input type is also an
 * `ImportAdapter` (the service passes each adapter only its own inputs).
 */
export type ImportAdapter<Input = unknown, State = unknown> = {
  type: ImportType;
  /** How duplicates are found, or null when the type has none. */
  duplicates: DuplicateRule | null;
  /** At least one field of each group must be mapped. */
  requiredGroups: string[][];
  /** The type's create schema (the write API's validation). */
  schema: z.ZodType<Input>;
  /**
   * The import format of a core input field; null leaves the field out of
   * the import, undefined uses the default for its kind.
   */
  formatOf?(field: ResolvedField): ImportFormat | null | undefined;
  /** Whether a core field must have a value, beyond the catalog's flag. */
  isRequired?(field: ResolvedField): boolean;
  /** Loads what `toInput` needs once per batch (e.g. pipelines and stages). */
  prepare?(db: DbOrTx): Promise<State>;
  /** The create input of a row (custom field values under `customFields`), before validation. */
  toInput(values: RowValues, state: State): RawInput;
  /** The field id a validation error path (zod path or service field key) belongs to. */
  fieldOfPath?(path: string): string;
  /** Normalized keys that identify the record (none: never a duplicate). */
  keys(input: Input): DuplicateKey[];
  /** An active record matching one of the keys. */
  findExisting(db: DbOrTx, keys: DuplicateKey[]): Promise<ExistingMatch | null>;
  /** Creates the record through the type's service; returns its id. */
  create(ctx: ServiceContext, input: Input): Promise<string>;
};

/** Core values and custom field values of a row, keyed for a create input. */
export function splitValues(values: RowValues): {
  core: Record<string, unknown>;
  customFields: Record<string, unknown>;
} {
  const core: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  for (const [id, value] of values) {
    if (id.startsWith("custom.")) customFields[id.slice("custom.".length)] = value;
    else core[id] = value;
  }
  return { core, customFields };
}
