import { afterEach, describe, expect, it, vi } from "vitest";
import type { FieldDescriptor } from "@crm/shared/api/records";
import type { SavedView } from "@crm/shared/api/views";
import {
  cleanFilter,
  completeRule,
  detailValues,
  downloadExport,
  formatColumns,
  hasExplicitListParams,
  isoToZonedInput,
  listQueryParams,
  newRule,
  nextSearch,
  overridesView,
  parseColumns,
  parseListSearch,
  patchBodyFor,
  resolveListState,
  withOperator,
  zonedInputToIso,
} from "./records";

const VIEW_ID = "11111111-1111-4111-8111-111111111111";
const PREVIEW_ID = "22222222-2222-4222-8222-222222222222";

function descriptor(
  key: string,
  kind: FieldDescriptor["kind"],
  extra: Partial<FieldDescriptor> = {},
): FieldDescriptor {
  return {
    key,
    label: key,
    kind,
    source: key.startsWith("custom.") ? "custom" : "core",
    filterable: true,
    sortable: true,
    editable: true,
    writable: true,
    required: false,
    defaultVisible: false,
    ...extra,
  };
}

const fields = [
  descriptor("name", "text", { primary: true, defaultVisible: true }),
  descriptor("email", "email", { defaultVisible: true }),
  descriptor("ownerId", "user", { defaultVisible: true }),
  descriptor("custom.region", "select"),
  descriptor("custom.budget", "currency"),
];

describe("parseListSearch", () => {
  it("keeps valid params and coerces values the router parsed as JSON", () => {
    const filter = {
      connector: "and",
      groups: [{ connector: "or", rules: [{ field: "email", operator: "is_not_empty" }] }],
    };
    expect(
      parseListSearch({
        q: 4711,
        filter,
        sort: "email",
        direction: "desc",
        page: "3",
        pageSize: 100,
        columns: "name,email:240,custom.region",
        view: VIEW_ID,
        preview: PREVIEW_ID,
      }),
    ).toEqual({
      q: "4711",
      filter,
      sort: "email",
      direction: "desc",
      page: 3,
      pageSize: 100,
      columns: "name,email:240,custom.region",
      view: VIEW_ID,
      preview: PREVIEW_ID,
    });
  });

  it("accepts the filter as a JSON string", () => {
    const filter = { connector: "or", groups: [] };
    expect(parseListSearch({ filter: JSON.stringify(filter) }).filter).toEqual(filter);
  });

  it("drops invalid params one by one", () => {
    expect(
      parseListSearch({
        q: "  ",
        filter: { connector: "xor", groups: [] },
        sort: "drop table",
        direction: "up",
        page: 0,
        pageSize: 33,
        view: "not-a-view",
        preview: "nope",
        columns: "name,email",
      }),
    ).toEqual({ columns: "name,email" });
    expect(parseListSearch({ filter: "{broken" })).toEqual({});
    expect(parseListSearch({ view: "all" })).toEqual({ view: "all" });
  });

  it("cleans up the columns param", () => {
    expect(parseColumns("name, email:9999,email,bad key,custom.region:30")).toEqual([
      { key: "name" },
      { key: "email", width: 640 },
      { key: "custom.region", width: 80 },
    ]);
    expect(parseListSearch({ columns: "!!!" })).toEqual({});
    expect(formatColumns([{ key: "name" }, { key: "email", width: 200 }])).toBe("name,email:200");
  });
});

describe("list state", () => {
  const view: SavedView = {
    id: VIEW_ID,
    entityType: "contact",
    name: "Donors",
    filters: {
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "custom.region", operator: "in", value: ["north"] }] }],
    },
    columns: [{ key: "email", width: 300 }, { key: "custom.budget" }],
    sort: { field: "custom.budget", direction: "desc" },
    settings: { pageSize: 25 },
    isShared: true,
    owner: { id: VIEW_ID, label: "Robin Example" },
    isDefault: true,
    canEdit: true,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("uses the defaults without params or view", () => {
    const state = resolveListState({}, fields);
    expect(state).toMatchObject({
      q: "",
      page: 1,
      pageSize: 50,
      direction: "asc",
      sort: undefined,
      viewId: undefined,
    });
    expect(state.columns).toEqual([{ key: "name" }, { key: "email" }, { key: "ownerId" }]);
  });

  it("applies the view, with URL params taking precedence", () => {
    const fromView = resolveListState({ view: VIEW_ID }, fields, view);
    expect(fromView.columns).toEqual([
      { key: "name" },
      { key: "email", width: 300 },
      { key: "custom.budget" },
    ]);
    expect(fromView).toMatchObject({
      sort: "custom.budget",
      direction: "desc",
      pageSize: 25,
      viewId: VIEW_ID,
    });
    expect(fromView.filter).toEqual(view.filters);

    const overridden = resolveListState(
      { view: VIEW_ID, sort: "email", columns: "email", pageSize: 200 },
      fields,
      view,
    );
    expect(overridden).toMatchObject({ sort: "email", direction: "desc", pageSize: 200 });
    expect(overridden.columns).toEqual([{ key: "name" }, { key: "email" }]);
  });

  it("drops unknown columns and keeps the primary column first", () => {
    expect(resolveListState({ columns: "email,gone,name:300" }, fields).columns).toEqual([
      { key: "name", width: 300 },
      { key: "email" },
    ]);
    expect(resolveListState({ columns: "gone" }, fields).columns).toEqual([
      { key: "name" },
      { key: "email" },
      { key: "ownerId" },
    ]);
  });

  it("knows when the URL decides what to show", () => {
    expect(hasExplicitListParams({})).toBe(false);
    expect(hasExplicitListParams({ preview: PREVIEW_ID })).toBe(false);
    expect(hasExplicitListParams({ view: "all" })).toBe(true);
    expect(hasExplicitListParams({ page: 2 })).toBe(true);
    expect(overridesView({ view: VIEW_ID, page: 2 })).toBe(false);
    expect(overridesView({ view: VIEW_ID, columns: "name" })).toBe(true);
  });

  it("resets the page unless asked to keep it", () => {
    expect(nextSearch({ page: 4, q: "a" }, { q: "ab" })).toEqual({ q: "ab" });
    expect(nextSearch({ page: 4, q: "a" }, { columns: "name" }, { keepPage: true })).toEqual({
      page: 4,
      q: "a",
      columns: "name",
    });
    expect(nextSearch({ q: "a", sort: "email" }, { sort: undefined })).toEqual({ q: "a" });
  });

  it("builds the list query", () => {
    const state = resolveListState(
      { q: "garden", sort: "email", filter: { connector: "and", groups: [] }, columns: "name,email:200" },
      fields,
    );
    expect(listQueryParams(state)).toEqual({
      page: 1,
      pageSize: 50,
      q: "garden",
      sort: "email",
      direction: "asc",
      columns: "name,email",
    });
  });
});

describe("filter rules", () => {
  it("starts with the kind's default operator and keeps fitting values", () => {
    expect(newRule(descriptor("email", "email"))).toEqual({
      field: "email",
      operator: "contains",
      value: "",
    });
    expect(newRule(descriptor("custom.region", "select"))).toEqual({
      field: "custom.region",
      operator: "in",
      value: [],
    });
    const rule = { field: "custom.budget", operator: "gt" as const, value: 10 };
    expect(withOperator(rule, "currency", "lt")).toEqual({ ...rule, operator: "lt" });
    expect(withOperator(rule, "currency", "between")).toEqual({
      field: "custom.budget",
      operator: "between",
      value: ["", ""],
    });
    expect(withOperator(rule, "currency", "is_empty")).toEqual({
      field: "custom.budget",
      operator: "is_empty",
    });
  });

  it("drops incomplete rules and types values", () => {
    const cleaned = cleanFilter(
      {
        connector: "or",
        groups: [
          {
            connector: "and",
            rules: [
              { field: "email", operator: "contains", value: "  example.org " },
              { field: "email", operator: "contains", value: "" },
              { field: "custom.budget", operator: "between", value: ["10", "2.5"] },
              { field: "custom.budget", operator: "gt", value: "x" },
            ],
          },
          { connector: "and", rules: [{ field: "custom.region", operator: "in", value: [] }] },
          { connector: "or", rules: [{ field: "elsewhere", operator: "equals", value: "kept" }] },
        ],
      },
      fields,
    );
    expect(cleaned).toEqual({
      connector: "or",
      groups: [
        {
          connector: "and",
          rules: [
            { field: "email", operator: "contains", value: "example.org" },
            { field: "custom.budget", operator: "between", value: [10, 2.5] },
          ],
        },
        { connector: "or", rules: [{ field: "elsewhere", operator: "equals", value: "kept" }] },
      ],
    });
  });
});

it("takes a date of a filter only with a year of four digits", () => {
  const rule = { field: "birthday", operator: "gt" as const, value: "0026-12-31" };
  expect(completeRule(rule, "date")).toBeNull();
  expect(completeRule({ ...rule, value: "2026-12-31" }, "date")).toEqual({ ...rule, value: "2026-12-31" });
  expect(
    completeRule({ ...rule, operator: "between", value: ["2026-01-01", "0026-12-31"] }, "date"),
  ).toBeNull();
});

describe("patch bodies and detail values", () => {
  it("sends core fields by key, custom fields in customFields and refs as ids", () => {
    expect(patchBodyFor(descriptor("email", "email"), "", 3)).toEqual({ version: 3, email: null });
    expect(patchBodyFor(descriptor("ownerId", "user"), { id: "u1", label: "Robin" }, 4)).toEqual({
      version: 4,
      ownerId: "u1",
    });
    expect(patchBodyFor(descriptor("custom.region", "select"), "north", 5)).toEqual({
      version: 5,
      customFields: { region: "north" },
    });
  });

  it("keys detail representations like the catalog", () => {
    expect(
      detailValues({
        email: "a@example.org",
        owner: { id: "u1", label: "Robin" },
        team: null,
        customFields: { region: "north" },
      }),
    ).toMatchObject({
      email: "a@example.org",
      ownerId: { id: "u1", label: "Robin" },
      teamId: null,
      "custom.region": "north",
    });
  });
});

describe("time zones", () => {
  it("converts between instants and wall time", () => {
    expect(isoToZonedInput("2026-07-01T10:30:00.000Z", "Europe/Paris")).toBe("2026-07-01T12:30");
    expect(zonedInputToIso("2026-07-01T12:30", "Europe/Paris")).toBe("2026-07-01T10:30:00.000Z");
    expect(zonedInputToIso("2026-01-15T09:00", "America/New_York")).toBe("2026-01-15T14:00:00.000Z");
  });

  it("rejects times skipped by a clock change", () => {
    expect(zonedInputToIso("2026-03-29T02:30", "Europe/Paris")).toBeNull();
    expect(zonedInputToIso("not a time", "UTC")).toBeNull();
  });
});

describe("downloadExport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("saves the file with a byte order mark, so spreadsheet programs read it as UTF-8", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("\uFEFFName\nZoë\n", { headers: { "content-type": "text/csv" } })),
    );
    let saved: Blob | undefined;
    URL.createObjectURL = (blob: Blob) => {
      saved = blob;
      return "blob:export";
    };
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await downloadExport("contact", {});
    const reader = new FileReader();
    const read = new Promise<ArrayBuffer>((resolve) => {
      reader.onload = () => resolve(reader.result as ArrayBuffer);
    });
    reader.readAsArrayBuffer(saved!);
    const bytes = new Uint8Array(await read);
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toBe("Name\nZoë\n");
  });
});
