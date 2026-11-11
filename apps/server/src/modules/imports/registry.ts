import { isImportType, type ImportType } from "@crm/shared/api/imports";
import { notFound } from "../../http/errors";
import type { ImportAdapter } from "./adapter";
import { contactAdapter } from "./contacts";
import { dealAdapter } from "./deals";
import { organizationAdapter } from "./organizations";

/** The import adapter of each importable record type. */
const ADAPTERS: Record<ImportType, ImportAdapter> = {
  contact: contactAdapter,
  organization: organizationAdapter,
  deal: dealAdapter,
};

export function importAdapter(type: string): ImportAdapter {
  if (!isImportType(type)) throw notFound("This record type can't be imported");
  return ADAPTERS[type];
}
