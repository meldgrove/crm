import type { ApiClient } from "./client";

/**
 * Request body schemas from the API's own OpenAPI document, so tools can
 * tell a language model exactly what a create or update accepts. The
 * document is the same for the life of the process; it is read once.
 */

type JsonSchema = Record<string, unknown>;
type OpenApiDocument = {
  paths?: Record<
    string,
    Record<string, { requestBody?: { content?: Record<string, { schema?: JsonSchema }> } }>
  >;
  components?: { schemas?: Record<string, JsonSchema> };
};

let document: Promise<OpenApiDocument> | undefined;

function loadDocument(api: ApiClient): Promise<OpenApiDocument> {
  document ??= api.getPublic<OpenApiDocument>("/openapi.json").catch((error: unknown) => {
    document = undefined;
    throw error;
  });
  return document;
}

const REF = "#/components/schemas/";

/** Inlines `$ref`s to component schemas (a reference cycle is left as a reference). */
function resolve(schema: unknown, components: Record<string, JsonSchema>, seen: string[] = []): unknown {
  if (Array.isArray(schema)) return schema.map((item) => resolve(item, components, seen));
  if (!schema || typeof schema !== "object") return schema;
  const ref = (schema as { $ref?: unknown }).$ref;
  if (typeof ref === "string" && ref.startsWith(REF)) {
    const name = ref.slice(REF.length);
    const target = components[name];
    if (!target || seen.includes(name)) return schema;
    return resolve(target, components, [...seen, name]);
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [key, resolve(value, components, seen)]),
  );
}

function bodySchema(doc: OpenApiDocument, path: string, method: string): unknown {
  const schema = doc.paths?.[path]?.[method]?.requestBody?.content?.["application/json"]?.schema;
  return schema ? resolve(schema, doc.components?.schemas ?? {}) : null;
}

/** The JSON schemas of `POST <path>` and `PATCH <path>/{id}` (null when the API has none). */
export async function requestSchemas(
  api: ApiClient,
  path: string,
): Promise<{ create: unknown; update: unknown }> {
  const doc = await loadDocument(api);
  return { create: bodySchema(doc, path, "post"), update: bodySchema(doc, `${path}/{id}`, "patch") };
}
