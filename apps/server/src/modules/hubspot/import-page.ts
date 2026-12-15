import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { contactCreateSchema, contactPatchSchema } from "@crm/shared/api/contacts";
import { organizationCreateSchema, organizationPatchSchema } from "@crm/shared/api/organizations";
import type { HubSpotIssue, HubSpotObject } from "@crm/shared/api/hubspot";
import { requireAccess, visibleWhere } from "../../access/records";
import type { UserPrincipal } from "../../auth/principal";
import type { ServiceContext } from "../../core/context";
import type { Db, Tx } from "../../db/client";
import {
  hubSpotIssues,
  hubSpotLinks as links,
  organizations,
  users,
  type HubSpotRunRow,
} from "../../db/schema";
import { suppress } from "../../email/suppression";
import { AppError } from "../../http/errors";
import { parseInput } from "../../http/openapi";
import { addOrganizationLink } from "../contacts/links";
import { createContact, loadContactRow, updateContact } from "../contacts/service";
import { createOrganization, loadOrganizationRow, updateOrganization } from "../organizations/service";
import type { HubSpotRecord } from "./client";
import { valuesFor, type Current } from "./mapping";
import { pageMatcher, type Match } from "./matching";

async function companyIds(ctx: ServiceContext, hubId: string, sourceIds: string[]) {
  if (!sourceIds.length) return [];
  const found = await ctx.db
    .select({ id: organizations.id, source: links.sourceId })
    .from(links)
    .innerJoin(organizations, eq(organizations.id, links.recordId))
    .where(
      and(
        eq(links.hubId, hubId),
        eq(links.object, "companies"),
        inArray(links.sourceId, sourceIds),
        visibleWhere(ctx, "organization"),
      ),
    );
  const bySource = new Map(found.map((r) => [r.source, r.id]));
  return sourceIds.map((id) => bySource.get(id)).filter((id) => id !== undefined);
}

async function save(
  ctx: ServiceContext,
  run: HubSpotRunRow,
  object: HubSpotObject,
  row: HubSpotRecord,
  ownerId: string,
  { recordId: id, version }: Match,
) {
  const values = (current?: Current) =>
    valuesFor(object, row, run.hubId, run.properties[object], ownerId, current);
  if (id) await requireAccess(ctx, object === "companies" ? "organization" : "contact", id, "write");
  if (object === "companies") {
    const current = id ? await loadOrganizationRow(ctx.db, id, { forUpdate: true }) : undefined;
    const record = current
      ? await updateOrganization(
          ctx,
          current.id,
          parseInput(organizationPatchSchema, { ...values(current), version: version ?? current.version }),
        )
      : await createOrganization(ctx, parseInput(organizationCreateSchema, values()));
    return { id: record.id, missingCompany: false };
  }

  const sources = [...new Set(row.companies)];
  const ids = await companyIds(ctx, run.hubId, sources);
  const current = id ? await loadContactRow(ctx.db, id, { forUpdate: true }) : undefined;
  const contact = current
    ? await updateContact(
        ctx,
        current.id,
        parseInput(contactPatchSchema, { ...values(current), version: version ?? current.version }),
      )
    : await createContact(
        ctx,
        parseInput(contactCreateSchema, {
          ...values(),
          organizations: ids.slice(0, 50).map((organizationId) => ({ organizationId })),
        }),
      );
  const held = new Set(contact.organizations.map((link) => link.organization.id));
  for (const organizationId of ids)
    if (!held.has(organizationId)) await addOrganizationLink(ctx, contact.id, { organizationId });
  return { id: contact.id, missingCompany: ids.length !== sources.length };
}

/** Keep every reported opt-out and hard bounce, also of records that end up in review. */
async function suppressReported(ctx: ServiceContext, rows: HubSpotRecord[]) {
  for (const { properties: p } of rows) {
    const reason = p.hs_email_hard_bounce_reason
      ? "bounced"
      : p.hs_email_optout === "true"
        ? "unsubscribed"
        : null;
    const email = z.email().max(320).safeParse(p.email?.trim());
    if (reason && email.success)
      await suppress(ctx.db, { email: email.data, reason, source: "hubspot" }, ctx);
  }
}

export async function importPage(
  tx: Tx,
  admin: UserPrincipal,
  run: HubSpotRunRow,
  object: HubSpotObject,
  rows: HubSpotRecord[],
) {
  const principal = { ...admin, via: { kind: "import" as const, id: admin.id, label: admin.name } };
  // Record services nest their own transactions under the page and row savepoints.
  const context = (db: Tx): ServiceContext => ({ db: db as unknown as Db, principal });
  // Before matching: suppressing raises the version of the contacts it marks.
  if (object === "contacts") await suppressReported(context(tx), rows);
  const matcher = await pageMatcher(context(tx), object, run.hubId, rows);
  const active = new Set(
    (await tx.select({ id: users.id }).from(users).where(eq(users.isActive, true))).map((u) => u.id),
  );
  const counts = { created: run.created, matched: run.matched, review: run.review };
  for (const row of rows) {
    const issue = async (
      reason: HubSpotIssue["reason"],
      candidates: string[] = [],
      fields: string[] = [],
    ) => {
      const issue = { object, sourceId: row.id, reason, candidates: candidates.slice(0, 10), fields };
      await tx.insert(hubSpotIssues).values({ runId: run.id, position: ++counts.review, issue });
    };
    const match = await matcher.match(row);
    if (match.candidates) {
      await issue("ambiguous", match.candidates);
      continue;
    }
    const owner = run.owners[row.properties.hubspot_owner_id ?? ""];
    try {
      const result = await tx.transaction(async (nested) => {
        const result = await save(
          context(nested),
          run,
          object,
          row,
          owner && active.has(owner) ? owner : admin.id,
          match,
        );
        if (!match.linked)
          await nested
            .insert(links)
            .values({ hubId: run.hubId, object, sourceId: row.id, recordId: result.id });
        return result;
      });
      matcher.remember(row, result.id);
      if (match.recordId) counts.matched++;
      else counts.created++;
      if (result.missingCompany) await issue("missingCompany", [result.id]);
    } catch (error) {
      if (!(error instanceof AppError) || ![404, 409, 422].includes(error.status)) throw error;
      await issue(error.status === 404 ? "deleted" : "invalid", [], Object.keys(error.fields ?? {}));
    }
  }
  return counts;
}
