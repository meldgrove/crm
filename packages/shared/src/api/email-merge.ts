/**
 * Merge fields: `{{namespace.field}}` placeholders in email subjects and
 * bodies, filled in per recipient when a message is sent.
 *
 * Naming scheme: a lowercase namespace and a camelCase field, separated by a
 * dot. Namespaces: `contact` (the recipient), `organization` (the recipient's
 * primary organization), `sender` (who sends, and the organization that runs
 * the CRM) and `unsubscribe` (the recipient's unsubscribe link). Other modules
 * add their own namespaces (for example `event` for event emails).
 */
export type MergeFieldDefinition = {
  key: string;
  label: { en: string; de: string };
  /** Shown in previews when no recipient is chosen. */
  example: string;
};

export const MERGE_FIELDS = [
  { key: "contact.firstName", label: { en: "First name", de: "Vorname" }, example: "Ada" },
  { key: "contact.lastName", label: { en: "Last name", de: "Nachname" }, example: "Moreno" },
  { key: "contact.name", label: { en: "Full name", de: "Vollständiger Name" }, example: "Ada Moreno" },
  { key: "contact.email", label: { en: "Email address", de: "E-Mail-Adresse" }, example: "ada@example.org" },
  { key: "contact.salutation", label: { en: "Salutation", de: "Anrede" }, example: "Dr." },
  {
    key: "organization.name",
    label: { en: "Organization (primary)", de: "Organisation (primär)" },
    example: "Example Society",
  },
  { key: "sender.name", label: { en: "Sender name", de: "Name des Absenders" }, example: "Grace Okafor" },
  {
    key: "sender.email",
    label: { en: "Sender email", de: "E-Mail des Absenders" },
    example: "grace@example.org",
  },
  {
    key: "sender.organization",
    label: { en: "Our organization", de: "Unsere Organisation" },
    example: "Example Association",
  },
  {
    key: "unsubscribe.url",
    label: { en: "Unsubscribe link", de: "Abmeldelink" },
    example: "https://crm.example.org/public/unsubscribe?token=example",
  },
] as const satisfies readonly MergeFieldDefinition[];

export type MergeFieldKey = (typeof MERGE_FIELDS)[number]["key"];

/** Fields that depend on the recipient: they need exactly one recipient per message. */
export const RECIPIENT_NAMESPACES = ["contact", "organization", "unsubscribe"] as const;

/**
 * One placeholder: `{{` + up to 100 characters without braces + `}}`. Keys are
 * trimmed, so `{{ contact.firstName }}` works too. Bounded and brace-free, so
 * scanning stays linear on any input.
 */
export const MERGE_FIELD_PATTERN = /\{\{([^{}]{1,100})\}\}/g;

/** The trimmed keys of every placeholder in the texts, in order of first use. */
export function findMergeFields(...texts: (string | null | undefined)[]): string[] {
  const keys = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(MERGE_FIELD_PATTERN)) keys.add(match[1]!.trim());
  }
  return [...keys];
}

/** True when a key belongs to a namespace that needs a single recipient. */
export function isRecipientField(key: string): boolean {
  const namespace = key.split(".")[0];
  return (RECIPIENT_NAMESPACES as readonly string[]).includes(namespace ?? "");
}
