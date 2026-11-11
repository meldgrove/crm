import { and, eq, isNull } from "drizzle-orm";
import {
  canFillTarget,
  CUSTOM_TARGET_PREFIX,
  type ContactOutcome,
  type FormAnswerValue,
  type FormSubmissionEvent,
} from "@crm/shared/api/forms";
import type { Actor } from "@crm/shared/attribution";
import { normalizeFieldValue } from "@crm/shared/custom-fields";
import { resolvePreferences } from "@crm/shared/preferences";
import type { Locale } from "@crm/shared/locales";
import type { Db, DbOrTx } from "../../db/client";
import { contacts, formSubmissions, forms, users } from "../../db/schema";
import { addActivity } from "../../core/activities";
import { emitEvent } from "../../core/events";
import { refreshSearchText } from "../../core/search-text";
import { lockDefinitionsShared } from "../../records/locks";
import { loadCustomDefinitions } from "../../records/fields";
import { config } from "../../config";
import { logger } from "../../logger";
import { intakeContact, type IntakeResult } from "../contacts/intake";
import { eventRepresentation, loadContactRow } from "../contacts/service";
import { notify } from "../notifications/notify";
import { activeFields, answersByLabel, answersSummary } from "./fields";
import type { FormRow } from "./service";

/**
 * Stores a public submission in one transaction: the answers; in contact
 * mode the contact (created with the mapped answers, or an existing contact
 * linked without any change), its timeline entry; the webhook event; and a
 * notification for the form's owner.
 */

export type SubmissionResult = { ok: true; submissionId: string } | { ok: false; reason: "closed" };

const NOTIFICATION_BODY: Record<Locale, string> = { en: "New submission", de: "Neue Einsendung" };

/** The answer to the question that fills `target`, as text. */
function mappedText(
  form: FormRow,
  answers: Readonly<Record<string, FormAnswerValue>>,
  target: string,
): string | undefined {
  const fieldId = Object.entries(form.contactMapping).find(([, value]) => value === target)?.[0];
  const value = fieldId ? answers[fieldId] : undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** Fills a new contact's custom fields from mapped answers. Values a field rejects are skipped. */
async function fillCustomFields(
  tx: DbOrTx,
  contactId: string,
  form: FormRow,
  answers: Readonly<Record<string, FormAnswerValue>>,
) {
  const targets = Object.entries(form.contactMapping).filter(([, target]) =>
    target.startsWith(CUSTOM_TARGET_PREFIX),
  );
  if (targets.length === 0) return;
  await lockDefinitionsShared(tx, "contact");
  const definitions = new Map(
    (await loadCustomDefinitions(tx, "contact"))
      .filter((definition) => !definition.isArchived)
      .map((definition) => [definition.key, definition]),
  );
  const types = new Map([...definitions].map(([key, definition]) => [key, definition.type]));
  const fieldTypes = new Map(activeFields(form.fields).map((field) => [field.id, field.type]));
  const values: Record<string, unknown> = {};
  for (const [fieldId, target] of targets) {
    const key = target.slice(CUSTOM_TARGET_PREFIX.length);
    const definition = definitions.get(key);
    const fieldType = fieldTypes.get(fieldId);
    if (!definition || !fieldType || !canFillTarget(fieldType, target, types)) continue;
    if (!Object.hasOwn(answers, fieldId)) continue;
    const result = normalizeFieldValue({ ...definition, isRequired: false }, answers[fieldId]);
    if (!result.ok) {
      logger.info({ formId: form.id, field: key }, "form answer skipped: the contact field rejects it");
      continue;
    }
    if (result.value !== null && !(Array.isArray(result.value) && result.value.length === 0)) {
      values[key] = result.value;
    }
  }
  if (Object.keys(values).length === 0) return;
  await tx.update(contacts).set({ customFields: values }).where(eq(contacts.id, contactId));
  await refreshSearchText(tx, "contact", [contactId]);
}

async function ownerLocale(db: DbOrTx, userId: string): Promise<Locale> {
  const [user] = await db.select({ preferences: users.preferences }).from(users).where(eq(users.id, userId));
  return resolvePreferences(user?.preferences, { locale: config().DEFAULT_LOCALE, timeZone: "UTC" }).locale;
}

/**
 * Records a submission of a published form. Answers to fields that left the
 * form since the page was rendered are ignored by the caller's parsing.
 * Returns `closed` when the form was closed, unpublished or deleted meanwhile.
 */
export async function recordSubmission(
  db: Db,
  formId: string,
  answers: Record<string, FormAnswerValue>,
  locale: Locale,
): Promise<SubmissionResult> {
  return db.transaction(async (tx) => {
    // A shared lock: closing the form waits for submissions in flight, and vice versa.
    const [form] = await tx
      .select()
      .from(forms)
      .where(and(eq(forms.id, formId), isNull(forms.deletedAt)))
      .for("share");
    if (!form || form.status !== "published") return { ok: false as const, reason: "closed" as const };
    const actor: Actor = { kind: "public_form", id: form.id, label: form.title };

    let contact: IntakeResult | null = null;
    const email = form.contactMode === "contact" ? mappedText(form, answers, "email") : undefined;
    if (email) {
      contact = await intakeContact(
        tx,
        {
          email,
          firstName: mappedText(form, answers, "firstName"),
          lastName: mappedText(form, answers, "lastName"),
          phone: mappedText(form, answers, "phone"),
          jobTitle: mappedText(form, answers, "jobTitle"),
          ownerId: form.ownerId,
          teamId: form.teamId,
          source: "form",
          tags: form.contactTags,
        },
        actor,
      );
      if (contact.outcome === "created") {
        await fillCustomFields(tx, contact.contactId, form, answers);
        await emitEvent(
          tx,
          "contact.created",
          await eventRepresentation(tx, await loadContactRow(tx, contact.contactId)),
        );
      }
    }

    const [submission] = await tx
      .insert(formSubmissions)
      .values({
        formId: form.id,
        answers,
        contactId: contact?.contactId ?? null,
        contactOutcome: (contact?.outcome ?? null) as ContactOutcome | null,
        locale,
      })
      .returning();

    if (contact) {
      await addActivity(tx, {
        entityType: "contact",
        entityId: contact.contactId,
        type: "form_submission",
        title: form.title,
        body: answersSummary(form.fields, answers),
        related: { type: "form", id: form.id },
        metadata: { formId: form.id, submissionId: submission!.id, outcome: contact.outcome },
        actor,
      });
    }

    const event: FormSubmissionEvent = {
      id: submission!.id,
      form: { id: form.id, title: form.title, slug: form.slug },
      answers,
      answersByLabel: answersByLabel(form.fields, answers),
      contactId: contact?.contactId ?? null,
      contactOutcome: contact?.outcome ?? null,
      locale,
      createdAt: submission!.createdAt.toISOString(),
    };
    await emitEvent(tx, "form.submission_created", event);

    if (form.ownerId) {
      await notify(tx, {
        userId: form.ownerId,
        type: "form_submission",
        title: form.title,
        body: NOTIFICATION_BODY[await ownerLocale(tx, form.ownerId)],
        entity: { type: "form", id: form.id },
      });
    }
    return { ok: true as const, submissionId: submission!.id };
  });
}
