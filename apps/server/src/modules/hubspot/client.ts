import { z } from "zod";
import { hubSpotScopes, type HubSpotCatalog, type HubSpotObject } from "@crm/shared/api/hubspot";
import { AppError, fieldError } from "../../http/errors";
import { standardProperties } from "./mapping";

const id = z.union([z.string().regex(/^\d+$/), z.int().nonnegative().transform(String)]);
const paging = z.object({ next: z.object({ after: z.string().min(1) }).optional() }).optional();
const record = z.object({
  id,
  properties: z.record(z.string(), z.string().nullable()),
  propertiesWithHistory: z
    .record(
      z.string(),
      z
        .array(z.object({ value: z.string().nullable(), timestamp: z.iso.datetime({ offset: true }) }))
        .nullable(),
    )
    .nullish(),
});
export type HubSpotRecord = z.infer<typeof record> & { companies: string[] };
const associations = z.object({
  status: z.literal("COMPLETE"),
  numErrors: z.literal(0).optional(),
  results: z.array(
    z.object({
      from: z.object({ id }),
      paging,
      to: z.array(
        z.object({
          toObjectId: id,
          associationTypes: z.array(z.object({ category: z.string(), typeId: z.number() })),
        }),
      ),
    }),
  ),
});
const ownerPage = z.object({
  paging,
  results: z.array(z.object({ id, email: z.string().nullish(), archived: z.boolean().optional() })),
});
const properties = z.object({
  results: z.array(
    z.object({
      name: z.string().min(1),
      label: z.string(),
      archived: z.boolean().optional(),
      dataSensitivity: z.string().optional(),
    }),
  ),
});

export function pageParams(object: HubSpotObject, extra: string[], subscriptions: string[]) {
  const params = new URLSearchParams({
    // Contacts request property history, which has a smaller page limit.
    limit: object === "contacts" ? "50" : "100",
    properties: [...new Set([...standardProperties[object], ...extra, ...subscriptions])].join(","),
  });
  if (object === "contacts")
    params.set("propertiesWithHistory", ["hs_email_optout", ...subscriptions].join(","));
  return params;
}

function unavailable() {
  return new AppError(503, "unavailable", "HubSpot could not complete the request. Try again later.");
}

// Never follow paging URLs, redirects or echo a response body. The credential
// goes only to HubSpot, including on retries and association reads.
export class HubSpot {
  constructor(private readonly token: string) {}
  private async request<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
    try {
      const response = await fetch(`https://api.hubapi.com${path}`, {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (
          response.status === 401 ||
          response.status === 403 ||
          (path.startsWith("/oauth/") && response.status === 400)
        )
          throw fieldError("token", "Check the HubSpot private app token and its read permissions.");
        throw unavailable();
      }
      return schema.parse(await response.json());
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
  }

  async catalog(): Promise<HubSpotCatalog> {
    const info = await this.request(
      "/oauth/v2/private-apps/get/access-token-info",
      z.object({ hubId: id, scopes: z.array(z.string()) }),
      { tokenKey: this.token },
    );
    if (hubSpotScopes.some((scope) => !info.scopes.includes(scope)))
      throw fieldError("token", "Give the HubSpot private app all listed read permissions.");
    const extras = async (object: HubSpotObject) => {
      const result = await this.request(`/crm/properties/2026-09/${object}`, properties);
      return result.results
        .filter(
          (p) =>
            !p.archived &&
            (!p.dataSensitivity || p.dataSensitivity === "non_sensitive") &&
            !standardProperties[object].includes(p.name) &&
            !p.name.includes(","),
        )
        .map(({ name, label }) => ({ name, label: label.trim() || name }))
        .sort((a, b) => a.label.localeCompare(b.label));
    };
    const [companies, contacts] = await Promise.all([extras("companies"), extras("contacts")]);
    return { hubId: info.hubId, companies, contacts };
  }

  async owners() {
    const owners = new Map<string, string>();
    const params = new URLSearchParams({ limit: "100" });
    for (;;) {
      const page = await this.request(`/crm/owners/2026-09?${params}`, ownerPage);
      for (const row of page.results)
        if (!row.archived && row.email) owners.set(row.id, row.email.trim().toLowerCase());
      if (!page.paging?.next) return owners;
      if (page.paging.next.after === params.get("after")) throw unavailable();
      params.set("after", page.paging.next.after);
    }
  }

  private async companyLinks(records: HubSpotRecord[]) {
    const byId = new Map(records.map((row) => [row.id, row.companies]));
    let inputs: { id: string; after?: string }[] = records.map(({ id }) => ({ id }));
    while (inputs.length) {
      const page = await this.request(
        "/crm/associations/2026-09/contacts/companies/batch/read",
        associations,
        { inputs },
      );
      const next: typeof inputs = [];
      for (const row of page.results) {
        const links = byId.get(row.from.id);
        if (!links) throw unavailable();
        for (const target of row.to) {
          const primary = target.associationTypes.some(
            (t) => t.category === "HUBSPOT_DEFINED" && t.typeId === 1,
          );
          if (primary) links.unshift(target.toObjectId);
          else links.push(target.toObjectId);
        }
        if (row.paging?.next) {
          const { after } = row.paging.next;
          if (inputs.some((i) => i.id === row.from.id && i.after === after)) throw unavailable();
          next.push({ id: row.from.id, after });
        }
      }
      inputs = next;
    }
  }

  async page(object: HubSpotObject, extra: string[], after: string | null, subscriptions: string[] = []) {
    const params = pageParams(object, extra, subscriptions);
    if (after) params.set("after", after);
    const page = await this.request(
      `/crm/objects/2026-09/${object}?${params}`,
      z.object({ results: z.array(record), paging }),
    );
    const cursor = page.paging?.next?.after ?? null;
    if (cursor && cursor === after) throw unavailable();
    const records = page.results.map((row): HubSpotRecord => ({ ...row, companies: [] }));
    if (object === "contacts") await this.companyLinks(records);
    return { records, cursor };
  }
}
