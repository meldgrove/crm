import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FilterState } from "@crm/shared/filters";
import { field, renderWithApp, stubApi } from "@/components/records/test-utils";
import { SegmentFormPage } from "./segment-form-page";
import { SegmentPage } from "./segment-page";

const ID = "00000000-0000-4000-8000-0000000000b1";
const fields = [
  field({ key: "addressCountry", kind: "text", label: "Country" }),
  field({ key: "tags", kind: "tags", label: "Tags" }),
];
const GERMANY: FilterState = {
  connector: "and",
  groups: [{ connector: "and", rules: [{ field: "addressCountry", operator: "equals", value: "DE" }] }],
};

const routes = {
  "GET /metadata/contact/fields": () => ({ entityType: "contact", fields, groups: [] }),
  "POST /segments/preview": () => ({ count: 12, sample: [] }),
  "GET /tags": () => ({ items: [] }),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("unfinished conditions of a segment", () => {
  it("are marked and keep a new segment from being created; no condition at all is fine", async () => {
    const calls = stubApi({ ...routes, "POST /segments": () => ({ id: ID }) });
    renderWithApp(<SegmentFormPage />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Name"), "Everybody");
    await user.click(screen.getByRole("radio", { name: "Dynamic" }));
    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    expect(screen.getByRole("listitem", { name: "Condition 1" })).toHaveTextContent(
      "Complete this condition or remove it",
    );
    await user.click(screen.getByRole("button", { name: "Create segment" }));
    expect(await screen.findByText(/has conditions that are not complete/)).toBeInTheDocument();
    const created = () => calls.filter((call) => call.path === "/segments");
    expect(created()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Remove condition" }));
    await user.click(screen.getByRole("button", { name: "Create segment" }));
    await waitFor(() => expect(created()).toHaveLength(1));
    expect(created()[0]!.body).toMatchObject({ type: "dynamic", filters: { connector: "and", groups: [] } });
  });

  it("can't be saved on the segment's page", async () => {
    const calls = stubApi({
      ...routes,
      [`GET /segments/${ID}`]: () => ({
        id: ID,
        name: "Germany",
        description: null,
        type: "dynamic",
        filters: GERMANY,
        filterProblem: null,
        memberCount: 12,
        owner: null,
        team: null,
        access: "manage",
        createdAt: "2026-11-01T10:00:00.000Z",
        updatedAt: "2026-11-01T10:00:00.000Z",
      }),
      [`GET /segments/${ID}/members`]: () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
      [`GET /segments/${ID}/usage`]: () => ({ items: [], mailings: [] }),
      [`PATCH /segments/${ID}`]: ({ body }) => body,
    });
    renderWithApp(<SegmentPage id={ID} search={{}} />);
    const user = userEvent.setup();
    expect(await screen.findByRole("textbox", { name: "Value" })).toHaveValue("DE");
    expect(screen.queryByText("Complete this condition or remove it")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add condition" }));
    const second = screen.getByRole("listitem", { name: "Condition 2" });
    expect(second).toHaveTextContent("Complete this condition or remove it");
    expect(screen.getByRole("button", { name: "Save conditions" })).toBeDisabled();

    await user.type(within(second).getByRole("textbox", { name: "Value" }), "FR");
    expect(screen.queryByText("Complete this condition or remove it")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save conditions" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(
      (calls.find((call) => call.method === "PATCH")!.body as { filters: FilterState }).filters.groups[0]!
        .rules,
    ).toHaveLength(2);
  });
});
