import { isRecordType, type RecordType } from "@crm/shared/entities";
import { notFound } from "../http/errors";
import type { RecordTypeDefinition } from "./definition";
import { contactType } from "./types/contact";
import { organizationType } from "./types/organization";
import { dealType } from "./types/deal";
import { eventType } from "./types/event";
import { meetingType } from "./types/meeting";

/**
 * Every record type the platform serves. Adding a type: write
 * `types/<type>.ts` exporting its definition and list it here.
 */
const TYPES: RecordTypeDefinition[] = [
  contactType,
  organizationType,
  dealType,
  eventType,
  meetingType,
].filter((type): type is RecordTypeDefinition => type !== null);

const REGISTRY = new Map<RecordType, RecordTypeDefinition>(TYPES.map((type) => [type.type, type]));

/** The definition of a registered record type; 404 for unknown or unregistered types. */
export function recordType(type: string): RecordTypeDefinition {
  const definition = isRecordType(type) ? REGISTRY.get(type) : undefined;
  if (!definition) throw notFound("Unknown record type");
  return definition;
}

export function isRegisteredType(type: string): type is RecordType {
  return isRecordType(type) && REGISTRY.has(type);
}

export function registeredTypes(): RecordTypeDefinition[] {
  return [...REGISTRY.values()];
}
