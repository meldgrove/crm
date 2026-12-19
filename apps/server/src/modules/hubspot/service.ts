import { and, desc, eq, isNotNull } from "drizzle-orm";
import { hubSpotObjects, hubSpotPageSize, type HubSpotRun, type HubSpotStart } from "@crm/shared/api/hubspot";
import { audit } from "../../core/audit";
import { requireSuperadmin, type ServiceContext } from "../../core/context";
import { encryptSecret } from "../../core/crypto";
import type { Db } from "../../db/client";
import {
  hubSpotReceipts,
  hubSpotRuns as runs,
  hubSpotIssues as issues,
  users,
  type HubSpotRunRow,
} from "../../db/schema";
import { conflict, fieldError, notFound } from "../../http/errors";
import { enqueue } from "../../jobs/queue";
import { createCustomField, listCustomFields } from "../metadata/service";
import { HubSpot, pageParams } from "./client";
import { extraKey } from "./mapping";

export async function inspectHubSpot(ctx: ServiceContext, token: string) {
  requireSuperadmin(ctx);
  return new HubSpot(token).catalog();
}

function present(row: HubSpotRunRow): HubSpotRun {
  const { id, hubId, stage, created, matched, review, started, waitingSince } = row;
  return {
    id,
    hubId,
    stage,
    created,
    matched,
    review,
    started: started.toISOString(),
    waitingSince: waitingSince?.toISOString() ?? null,
    issues: [],
    reconciliation: row.reconciliation,
  };
}

export async function latestRun(ctx: ServiceContext, page: number) {
  requireSuperadmin(ctx);
  const [row] = await ctx.db.select().from(runs).orderBy(desc(runs.started)).limit(1);
  if (!row) return null;
  const report = present(row);
  if (row.review) {
    const items = await ctx.db
      .select()
      .from(issues)
      .where(eq(issues.runId, row.id))
      .orderBy(issues.position)
      .offset((page - 1) * hubSpotPageSize)
      .limit(hubSpotPageSize);
    report.issues = items.map((item) => item.issue);
  }
  return report;
}

const reportSize = 250;
export async function reportPage(ctx: ServiceContext, id: string, page: number) {
  requireSuperadmin(ctx);
  const [run] = await ctx.db
    .select({ stage: runs.stage, reconciliation: runs.reconciliation })
    .from(runs)
    .where(eq(runs.id, id));
  if (!run?.reconciliation) throw notFound();
  if (run.stage === "companies" || run.stage === "contacts") throw conflict("Wait for the import to finish.");
  const rows = await ctx.db
    .select({ receipt: hubSpotReceipts.receipt })
    .from(hubSpotReceipts)
    .where(eq(hubSpotReceipts.runId, id))
    .orderBy(hubSpotReceipts.position)
    .offset((page - 1) * reportSize)
    .limit(reportSize + 1);
  return { rows: rows.slice(0, reportSize).map((row) => row.receipt), more: rows.length > reportSize };
}

export async function startHubSpot(ctx: ServiceContext, input: HubSpotStart) {
  const admin = requireSuperadmin(ctx);
  const api = new HubSpot(input.token);
  const catalog = await api.catalog();
  if (input.hubId !== catalog.hubId) throw fieldError("token", "Connect to the same HubSpot account again.");
  const owners = await api.owners();
  return ctx.db.transaction(async (tx) => {
    const people = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.isActive, true));
    const byEmail = Map.groupBy(people, (u) => u.email.toLowerCase());
    const matched: Record<string, string> = {};
    for (const [id, email] of owners) {
      const matches = byEmail.get(email);
      if (matches?.length === 1) matched[id] = matches[0]!.id;
    }
    const subscriptions = Object.fromEntries(
      catalog.contacts.filter((p) => /^hs_email_optout_\d+$/.test(p.name)).map((p) => [p.name, p.label]),
    );
    const properties = {
      contacts: [...new Set(input.contacts)],
      companies: [...new Set(input.companies)],
      subscriptions,
    };
    const empty = { created: 0, matched: 0, skipped: 0, duplicates: 0, suppressed: 0 };
    const [run] = await tx
      .insert(runs)
      .values({
        hubId: catalog.hubId,
        adminId: admin.id,
        secret: encryptSecret(input.token),
        owners: matched,
        reconciliation: { companies: empty, contacts: empty },
        properties,
      })
      .onConflictDoNothing()
      .returning();
    if (!run) throw conflict("A HubSpot import is already running.");
    const nested = { ...ctx, db: tx as unknown as Db };
    for (const object of hubSpotObjects) {
      const entity = object === "contacts" ? "contact" : "organization";
      const existing = await listCustomFields(nested, entity);
      const flags = object === "contacts" ? Object.keys(subscriptions) : [];
      if (pageParams(object, properties[object], flags).toString().length > 7000) {
        if (pageParams(object, [], flags).toString().length > 7000)
          throw fieldError(object, "Too many subscription types to safely import from this account.");
        throw fieldError(object, "Select fewer extra properties.");
      }
      for (const name of properties[object]) {
        const property = catalog[object].find((p) => p.name === name);
        if (!property) throw fieldError(object, "Reload the available HubSpot properties.");
        const key = extraKey(run.hubId, name);
        const field = existing.find((f) => f.key === key);
        if (field) {
          if (field.isArchived || field.type !== "textarea")
            throw fieldError(object, `Check the CRM field ${field.label} before importing.`);
        } else {
          await createCustomField(nested, entity, {
            key,
            type: "textarea",
            label: `HubSpot · ${property.label}`.slice(0, 200),
            description: `HubSpot ${run.hubId} · ${name}`,
            validation: { maxLength: 65536 },
          });
        }
      }
    }
    await audit(tx, ctx, {
      action: "start",
      entityType: "hubspot_import",
      entityId: run.id,
      changes: {
        hubId: run.hubId,
        properties: { contacts: properties.contacts, companies: properties.companies },
      },
    });
    await enqueue(tx, "hubspot.page", { id: run.id, step: 0 });
    return present(run);
  });
}

export async function stopHubSpot(ctx: ServiceContext, id: string) {
  requireSuperadmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(runs)
      .set({ secret: null, owners: {}, stage: "stopped", waitingSince: null })
      .where(and(eq(runs.id, id), isNotNull(runs.secret)))
      .returning();
    if (!row) throw conflict("This import has already stopped.");
    await audit(tx, ctx, { action: "stop", entityType: "hubspot_import", entityId: id });
    return present(row);
  });
}
