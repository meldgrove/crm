import Papa from "papaparse";
import { and, count, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type {
  ContactOutcome,
  ContactSubmissionList,
  ContactSubmissionsQuery,
  FormAnswerValue,
  FormSubmission,
  FormSubmissionDetail,
  SubmissionExport,
  SubmissionList,
  SubmissionListQuery,
  SubmissionOutcomeFilter,
} from "@crm/shared/api/forms";
import { EXPORT_ROW_LIMIT } from "@crm/shared/api/records";
import { roleAtLeast } from "@crm/shared/roles";
import type { DbOrTx } from "../../db/client";
import { activities, contacts, formSubmissions, forms } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { searchCondition } from "../../core/search-text";
import { filterAccessible, requireAccess, visibleWhere } from "../../access/records";
import { forbidden, notFound, validationError } from "../../http/errors";
import { config } from "../../config";
import { contactName } from "../contacts/service";
import { activeFields, answerText, presentField } from "./fields";
import { READ_SCOPE, WRITE_SCOPE, loadFormRow, type FormRow } from "./service";

/**
 * Submissions of a form: list (newest first, search in answers, contact
 * outcome filter), read, delete and CSV export. Read access on the form
 * covers its submissions; deleting one needs manage access.
 */

type SubmissionRow = typeof formSubmissions.$inferSelect;

/** Contacts the principal may see, by id: their names. API keys also need `contacts:read`. */
async function readableContacts(ctx: ServiceContext, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  if (ctx.principal.kind === "api_key" && !ctx.principal.scopes.includes("contacts:read")) return new Map();
  const visible = [...(await filterAccessible(ctx, "contact", wanted, "read"))];
  if (visible.length === 0) return new Map();
  const rows = await ctx.db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
    })
    .from(contacts)
    .where(inArray(contacts.id, visible));
  return new Map(rows.map((row) => [row.id, contactName(row) || row.email || ""]));
}

function presentSubmission(row: SubmissionRow, names: Map<string, string>): FormSubmission {
  const label = row.contactId ? names.get(row.contactId) : undefined;
  return {
    id: row.id,
    formId: row.formId,
    answers: row.answers as Record<string, FormAnswerValue>,
    contactOutcome: row.contactOutcome,
    contact: row.contactId && label !== undefined ? { id: row.contactId, label } : null,
    locale: row.locale,
    createdAt: row.createdAt.toISOString(),
  };
}

function listConditions(formId: string, query: { q?: string; outcome?: SubmissionOutcomeFilter }): SQL {
  const conditions: (SQL | undefined)[] = [eq(formSubmissions.formId, formId)];
  if (query.q) conditions.push(searchCondition(sql`crm_fold(${formSubmissions.answers}::text)`, query.q));
  if (query.outcome === "none") conditions.push(isNull(formSubmissions.contactOutcome));
  else if (query.outcome)
    conditions.push(eq(formSubmissions.contactOutcome, query.outcome as ContactOutcome));
  return and(...conditions)!;
}

/** `GET /forms/{id}/submissions`. */
export async function listSubmissions(
  ctx: ServiceContext,
  formId: string,
  query: SubmissionListQuery,
): Promise<SubmissionList> {
  requireScope(ctx, READ_SCOPE);
  await requireAccess(ctx, "form", formId, "read");
  const where = listConditions(formId, query);
  const [total] = await ctx.db.select({ count: count() }).from(formSubmissions).where(where);
  const rows = await ctx.db
    .select()
    .from(formSubmissions)
    .where(where)
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  const names = await readableContacts(
    ctx,
    rows.map((row) => row.contactId),
  );
  return {
    items: rows.map((row) => presentSubmission(row, names)),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** A submission of an active form, or 404. */
async function loadSubmission(db: DbOrTx, id: string): Promise<{ submission: SubmissionRow; form: FormRow }> {
  const [row] = await db
    .select({ submission: formSubmissions, form: forms })
    .from(formSubmissions)
    .innerJoin(forms, eq(forms.id, formSubmissions.formId))
    .where(and(eq(formSubmissions.id, id), isNull(forms.deletedAt)));
  if (!row) throw notFound();
  return row;
}

/** `GET /submissions/{id}`: the answers with every question they may refer to. */
export async function getSubmission(ctx: ServiceContext, id: string): Promise<FormSubmissionDetail> {
  requireScope(ctx, READ_SCOPE);
  const { submission, form } = await loadSubmission(ctx.db, id);
  await requireAccess(ctx, "form", form.id, "read");
  const names = await readableContacts(ctx, [submission.contactId]);
  return {
    ...presentSubmission(submission, names),
    form: { id: form.id, label: form.title },
    fields: form.fields.map((field) => ({ ...presentField(field), removed: field.removed === true })),
  };
}

/**
 * `DELETE /submissions/{id}`: removes the answers for good, and the timeline
 * entry that showed them on the contact. The audit entry keeps ids only.
 */
export async function deleteSubmission(ctx: ServiceContext, id: string): Promise<void> {
  requireScope(ctx, WRITE_SCOPE);
  await ctx.db.transaction(async (tx) => {
    const { submission, form } = await loadSubmission(tx, id);
    await requireAccess(ctx, "form", form.id, "manage", tx);
    await tx.delete(formSubmissions).where(eq(formSubmissions.id, id));
    await tx
      .update(activities)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(activities.type, "form_submission"),
          eq(activities.relatedType, "form"),
          eq(activities.relatedId, form.id),
          sql`${activities.metadata}->>'submissionId' = ${id}`,
          isNull(activities.deletedAt),
        ),
      );
    await audit(tx, ctx, {
      action: "delete",
      entityType: "form_submission",
      entityId: id,
      changes: { formId: form.id, contactId: submission.contactId },
    });
  });
}

/** `GET /submissions?contactId=`: a contact's submissions to forms the principal can read. */
export async function contactSubmissions(
  ctx: ServiceContext,
  query: ContactSubmissionsQuery,
): Promise<ContactSubmissionList> {
  requireScope(ctx, READ_SCOPE);
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "contact", query.contactId, "read");
  const where = and(eq(formSubmissions.contactId, query.contactId), visibleWhere(ctx, "form", "read"));
  const [total] = await ctx.db
    .select({ count: count() })
    .from(formSubmissions)
    .innerJoin(forms, eq(forms.id, formSubmissions.formId))
    .where(where);
  const rows = await ctx.db
    .select({ submission: formSubmissions, title: forms.title })
    .from(formSubmissions)
    .innerJoin(forms, eq(forms.id, formSubmissions.formId))
    .where(where)
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  const names = await readableContacts(ctx, [query.contactId]);
  return {
    items: rows.map((row) => ({
      ...presentSubmission(row.submission, names),
      form: { id: row.submission.formId, label: row.title },
    })),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

// ── Export ───────────────────────────────────────────────────────────────

/** Cells starting like a formula are prefixed so spreadsheets show them as text. */
export function csvText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const OUTCOME_LABELS: Record<ContactOutcome, string> = {
  created: "New contact",
  matched: "Unverified match",
};

export type SubmissionCsv = { csv: string; filename: string; rowCount: number };

/**
 * `POST /forms/{id}/submissions/export`: CSV with one column per question
 * (removed ones last, marked), the contact, a link to it and the outcome.
 * Same search and filter as the list; at most EXPORT_ROW_LIMIT rows, larger
 * sets are refused. Viewers can't export. Audited.
 */
export async function exportSubmissions(
  ctx: ServiceContext,
  formId: string,
  request: SubmissionExport,
): Promise<SubmissionCsv> {
  requireScope(ctx, READ_SCOPE);
  if (!roleAtLeast(ctx.principal.role, "member")) throw forbidden("Viewers can't export submissions");
  await requireAccess(ctx, "form", formId, "read");
  const form = await loadFormRow(ctx.db, formId);
  const where = listConditions(formId, request);
  const [total] = await ctx.db.select({ count: count() }).from(formSubmissions).where(where);
  if ((total?.count ?? 0) > EXPORT_ROW_LIMIT) {
    const message = `This view has ${total!.count} submissions; exports are limited to ${EXPORT_ROW_LIMIT}. Narrow the search or filter first.`;
    throw validationError({ _: [message] }, message);
  }
  const rows = await ctx.db
    .select()
    .from(formSubmissions)
    .where(where)
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id));
  const names = await readableContacts(
    ctx,
    rows.map((row) => row.contactId),
  );
  const removed = form.fields.filter((field) => field.removed);
  const columns = [...activeFields(form.fields), ...removed];
  const header = [
    "Submitted at",
    "Language",
    ...columns.map((field) => (field.removed ? `${field.label} (removed)` : field.label)),
    "Contact",
    "Contact link",
    "Contact outcome",
  ];
  const data = rows.map((row) => {
    const answers = row.answers as Record<string, unknown>;
    const name = row.contactId ? names.get(row.contactId) : undefined;
    return [
      row.createdAt.toISOString(),
      row.locale,
      ...columns.map((field) => {
        const value = answers[field.id];
        return typeof value === "number" ? String(value) : csvText(answerText(field, value));
      }),
      name !== undefined ? csvText(name) : "",
      name !== undefined && row.contactId ? `${config().APP_URL}/contacts/${row.contactId}` : "",
      row.contactOutcome ? OUTCOME_LABELS[row.contactOutcome] : "",
    ];
  });
  const csv = Papa.unparse({ fields: header.map(csvText), data }, { newline: "\r\n" });
  await audit(ctx.db, ctx, {
    action: "export",
    entityType: "form",
    entityId: formId,
    changes: { rowCount: rows.length, q: request.q ?? null, outcome: request.outcome ?? null },
  });
  const date = new Date().toISOString().slice(0, 10);
  return { csv, filename: `${form.slug}-submissions-${date}.csv`, rowCount: rows.length };
}
