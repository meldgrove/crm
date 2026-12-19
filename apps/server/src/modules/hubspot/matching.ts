import { and, eq, sql } from "drizzle-orm";
import type { HubSpotObject } from "@crm/shared/api/hubspot";
import { visibleWhere } from "../../access/records";
import type { ServiceContext } from "../../core/context";
import { contacts, hubSpotLinks as links, organizations } from "../../db/schema";
import { param } from "../../records/sql";
import { domainOf, PERSONAL_EMAIL_DOMAINS, websiteDomain } from "../organizations/similar";
import type { HubSpotRecord } from "./client";
import { addresses } from "./mapping";

function nameOf(object: HubSpotObject, { properties: p }: HubSpotRecord) {
  const name =
    object === "companies"
      ? p.name
      : p.firstname?.trim() && p.lastname?.trim()
        ? `${p.firstname} ${p.lastname}`
        : null;
  return name?.trim().toLowerCase().replace(/\s+/g, " ") || null;
}
function domains({ properties: p }: HubSpotRecord) {
  return [
    ...new Set(
      [domainOf(p.domain), domainOf(p.website)].filter(
        (d): d is string => !!d && !PERSONAL_EMAIL_DOMAINS.has(d),
      ),
    ),
  ];
}

export type Match = {
  recordId?: string;
  candidates?: string[];
  linked?: boolean;
  duplicate?: boolean;
  version?: number;
};

// Look up unindexed name and website keys once per page. Only a unique
// email or company domain can authorize a merge on the first import.
export async function pageMatcher(
  ctx: ServiceContext,
  object: HubSpotObject,
  hubId: string,
  rows: HubSpotRecord[],
) {
  const names = new Map<string, Set<string>>();
  const hosts = new Map<string, Set<string>>();
  const versions = new Map<string, number>();
  function add(index: Map<string, Set<string>>, key: string | null, id: string) {
    if (!key) return;
    const values = index.get(key) ?? new Set<string>();
    values.add(id);
    index.set(key, values);
  }
  const company = object === "companies";
  const table = company ? organizations : contacts;
  const name = company
    ? sql`${organizations.name}`
    : sql`concat_ws(' ',${contacts.firstName},${contacts.lastName})`;
  const key = sql<string>`lower(regexp_replace(btrim(${name}), '\\s+', ' ', 'g'))`;
  const host = company ? websiteDomain(sql`${organizations.website}`) : sql`null::text`;
  const keys = rows.map((row) => nameOf(object, row)).filter((k) => k !== null);
  const domainKeys = company ? rows.flatMap(domains) : [];
  const existing = await ctx.db
    .select({ id: table.id, version: table.version, key, host: sql<string | null>`${host}` })
    .from(table)
    .where(
      and(
        visibleWhere(ctx, company ? "organization" : "contact"),
        sql`(${key}=any(${param.textArray(keys)}) or ${host}=any(${param.textArray(domainKeys)}))`,
      ),
    );
  for (const entry of existing) {
    versions.set(entry.id, entry.version);
    add(names, entry.key, entry.id);
    add(hosts, entry.host, entry.id);
  }
  const scope = and(eq(links.hubId, hubId), eq(links.object, object));
  return {
    remember(row: HubSpotRecord, id: string) {
      add(names, nameOf(object, row), id);
      if (company) for (const domain of domains(row)) add(hosts, domain, id);
    },
    async match(row: HubSpotRecord): Promise<Match> {
      const [linked] = await ctx.db
        .select()
        .from(links)
        .where(and(scope, eq(links.sourceId, row.id)));
      if (linked) return { recordId: linked.recordId, linked: true };

      const strong = new Set<string>();
      if (company) {
        for (const domain of domains(row)) for (const id of hosts.get(domain) ?? []) strong.add(id);
      } else {
        const emails = param.textArray(addresses(row));
        const hits = await ctx.db
          .select({ id: contacts.id, version: contacts.version })
          .from(contacts)
          .where(
            and(
              visibleWhere(ctx, "contact"),
              sql`(${contacts.email}=any(${emails}) or ${contacts.additionalEmails} && ${emails})`,
            ),
          );
        for (const hit of hits) {
          strong.add(hit.id);
          versions.set(hit.id, hit.version);
        }
      }
      const possible = names.get(nameOf(object, row) ?? "") ?? [];
      const candidates = [...new Set([...strong, ...possible])];
      if (candidates.length === 0) return {};
      const recordId = candidates[0]!;
      if (strong.size !== 1 || (company && candidates.length > 1)) return { candidates };
      const [taken] = await ctx.db
        .select()
        .from(links)
        .where(and(scope, eq(links.recordId, recordId)));
      // Match on the version we inspected, even if a concurrent edit moves the address.
      return taken ? { candidates, duplicate: true } : { recordId, version: versions.get(recordId) };
    },
  };
}
