import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FieldCatalog, RecordList } from "@crm/shared/api/records";
import type { SavedView } from "@crm/shared/api/views";
import type { ListSearch } from "@/lib/records";
import { RecordListPage } from "./record-list-page";
import { field, renderWithApp, stubApi } from "./test-utils";

const VIEW_ID = "33333333-3333-4333-8333-333333333333";
const ADA = "44444444-4444-4444-8444-444444444444";
const GRACE = "55555555-5555-4555-8555-555555555555";

const catalog: FieldCatalog = {
  entityType: "contact",
  groups: [],
  fields: [
    field({ key: "name", kind: "text", label: "Name", primary: true, defaultVisible: true, editable: false }),
    field({ key: "email", kind: "email", label: "Email", defaultVisible: true }),
    field({ key: "createdAt", kind: "datetime", label: "Created", editable: false }),
  ],
};

const view: SavedView = {
  id: VIEW_ID,
  entityType: "contact",
  name: "Volunteers",
  filters: { connector: "and", groups: [] },
  columns: [{ key: "name" }, { key: "email" }],
  sort: null,
  settings: {},
  isShared: false,
  owner: { id: VIEW_ID, label: "Robin Example" },
  isDefault: true,
  canEdit: true,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const list: RecordList = {
  total: 2,
  page: 1,
  pageSize: 50,
  items: [
    { id: ADA, version: 3, access: "write", values: { name: "Ada Example", email: "ada@example.org" } },
    { id: GRACE, version: 1, access: "read", values: { name: "Grace Example", email: "grace@example.org" } },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RecordListPage", () => {
  it("opens the personal default view when the URL does not say what to show", async () => {
    const calls = stubApi({
      "GET /metadata/contact/fields": () => catalog,
      "GET /views": () => [view],
      "GET /contacts": () => list,
    });
    const onSearchChange = vi.fn();
    renderWithApp(
      <RecordListPage entityType="contact" title="Contacts" search={{}} onSearchChange={onSearchChange} />,
    );

    await waitFor(() =>
      expect(onSearchChange).toHaveBeenCalledWith({ view: VIEW_ID, preview: undefined }, { replace: true }),
    );
    expect(calls.some((call) => call.path === "/contacts")).toBe(false);
  });

  it("keeps an active cell through refreshes and reloads only when asked", async () => {
    const user = userEvent.setup();
    let current = list;
    const calls = stubApi({
      "GET /metadata/contact/fields": () => catalog,
      "GET /views": () => [],
      "GET /contacts": () => current,
    });
    const { queryClient } = renderWithApp(
      <RecordListPage
        entityType="contact"
        title="Contacts"
        search={{ view: "all" }}
        onSearchChange={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: /Edit Email ada/ }));
    const input = screen.getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "draft@example.org");
    current = {
      ...list,
      items: [{ ...list.items[0]!, version: 4, values: { name: "Ada Example", email: "new@example.org" } }],
    };
    await act(() => queryClient.refetchQueries({ queryKey: ["contacts", "list"] }));
    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(input).toHaveValue("draft@example.org");
    await user.keyboard("{Enter}");
    await user.click(reload);
    expect(await screen.findByRole("button", { name: /Edit Email new/ })).toBeInTheDocument();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("lists, sorts, selects and edits records from the URL state", async () => {
    const calls = stubApi({
      "GET /metadata/contact/fields": () => catalog,
      "GET /views": () => [view],
      "GET /contacts": () => list,
      [`PATCH /contacts/${ADA}`]: () => ({ id: ADA, version: 4 }),
    });
    const onSearchChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <RecordListPage
        entityType="contact"
        title="Contacts"
        search={{ view: "all", q: "example", columns: "name,email:240,createdAt" }}
        onSearchChange={onSearchChange}
      />,
    );

    const table = await screen.findByRole("table", { name: "Contacts list" });
    expect(within(table).getByRole("link", { name: "Ada Example" })).toHaveAttribute(
      "href",
      `/contacts/${ADA}`,
    );
    const query = calls.find((call) => call.path === "/contacts")!.url.searchParams;
    expect(query.get("q")).toBe("example");
    expect(query.get("columns")).toBe("name,email,createdAt");
    expect(screen.getByText("1–2 of 2")).toBeInTheDocument();

    // Read-only rows have no editor; locked fields show a lock on writable rows.
    expect(within(table).getAllByRole("button", { name: /^Edit Email/ })).toHaveLength(1);
    expect(within(table).getByLabelText("You can't edit Created")).toBeInTheDocument();

    await user.click(within(table).getByRole("button", { name: "Sort by Email" }));
    expect(onSearchChange).toHaveBeenLastCalledWith(
      { view: "all", q: "example", columns: "name,email:240,createdAt", sort: "email", direction: "asc" },
      { replace: undefined },
    );

    await user.click(within(table).getByRole("checkbox", { name: "Select all rows on this page" }));
    expect(screen.getByRole("region", { name: "2 selected" })).toBeInTheDocument();

    await user.click(within(table).getByRole("button", { name: /^Edit Email/ }));
    const input = within(table).getByRole("textbox", { name: "Edit Email" });
    await user.clear(input);
    await user.type(input, "ada.moreno@example.org{Enter}");
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({
      version: 3,
      email: "ada.moreno@example.org",
    });
  });

  it("selects only the current server page and clears selection when changing pages", async () => {
    const contacts: RecordList["items"] = Array.from({ length: 26 }, (_, index) => ({
      id: `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`,
      version: 1,
      access: "read",
      values: { name: `Person ${index + 1}` },
    }));
    stubApi({
      "GET /metadata/contact/fields": () => catalog,
      "GET /views": () => [],
      "GET /contacts": ({ url }) => {
        const page = Number(url.searchParams.get("page"));
        const pageSize = Number(url.searchParams.get("pageSize"));
        return {
          total: contacts.length,
          page,
          pageSize,
          items: contacts.slice((page - 1) * pageSize, page * pageSize),
        };
      },
    });
    function Contacts() {
      const [search, setSearch] = useState<ListSearch>({ view: "all", pageSize: 25 });
      return (
        <RecordListPage entityType="contact" title="Contacts" search={search} onSearchChange={setSearch} />
      );
    }
    const user = userEvent.setup();
    renderWithApp(<Contacts />);

    await user.click(await screen.findByRole("checkbox", { name: "Select Person 1" }));
    const selectAll = screen.getByRole("checkbox", { name: "Select all rows on this page" });
    expect(selectAll).toBePartiallyChecked();
    await user.click(selectAll);
    expect(screen.getByRole("region", { name: "25 selected" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByRole("checkbox", { name: "Select Person 26" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByRole("checkbox", { name: "Select Person 1" })).not.toBeChecked();
  });

  it("resizes columns with the keyboard", async () => {
    stubApi({
      "GET /metadata/contact/fields": () => catalog,
      "GET /views": () => [],
      "GET /contacts": () => list,
    });
    const onSearchChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <RecordListPage
        entityType="contact"
        title="Contacts"
        search={{ view: "all" }}
        onSearchChange={onSearchChange}
      />,
    );
    const handle = await screen.findByRole("separator", { name: "Resize Email" });
    handle.focus();
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(onSearchChange).toHaveBeenLastCalledWith(
      { view: "all", columns: "name,email:220" },
      { replace: true },
    );
    await user.keyboard("{Home}");
    expect(onSearchChange).toHaveBeenLastCalledWith(
      { view: "all", columns: "name,email:80" },
      { replace: true },
    );
  });
});
