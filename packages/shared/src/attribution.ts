/**
 * Who created or last changed a record. Labels are snapshots: renaming a user
 * or revoking an API key does not rewrite earlier attribution.
 */
export const ACTOR_KINDS = [
  "user",
  "api_key",
  "import",
  "public_form",
  "public_registration",
  "system",
  "unknown",
] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export type Actor = { kind: ActorKind; id: string | null; label: string | null };

export const UNKNOWN_ACTOR: Actor = { kind: "unknown", id: null, label: null };
