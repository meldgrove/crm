import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FilterState } from "@crm/shared/filters";
import { EMPTY_FILTER } from "@/lib/records";
import { FilterBuilder, FilterPopover } from "./filter-builder";
import { field, renderWithApp, stubApi } from "./test-utils";

const fields = [
  field({ key: "name", kind: "text", label: "Name", primary: true }),
  field({ key: "email", kind: "email", label: "Email" }),
  field({ key: "createdAt", kind: "datetime", label: "Created" }),
  field({ key: "notes", kind: "textarea", label: "Notes", filterable: false }),
  field({
    key: "custom.region",
    kind: "select",
    label: "Region",
    options: [
      { value: "north", label: "North", color: "blue", archived: false },
      { value: "south", label: "South", color: "green", archived: true },
    ],
  }),
  field({ key: "custom.budget", kind: "currency", label: "Budget" }),
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Controlled({ initial, onChange }: { initial: FilterState; onChange: (state: FilterState) => void }) {
  const [state, setState] = useState(initial);
  return (
    <FilterBuilder
      fields={fields}
      value={state}
      onChange={(next) => {
        setState(next);
        onChange(next);
      }}
    />
  );
}

async function choose(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement, option: string) {
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("FilterBuilder", () => {
  it("shows a saved filter: groups, operators per kind, archived options and relative dates", async () => {
    stubApi({});
    const state: FilterState = {
      connector: "or",
      groups: [
        {
          connector: "and",
          rules: [
            { field: "custom.region", operator: "in", value: ["south"] },
            { field: "createdAt", operator: "in_last_days", value: 30 },
          ],
        },
        { connector: "and", rules: [{ field: "email", operator: "is_empty" }] },
      ],
    };
    renderWithApp(<Controlled initial={state} onChange={() => undefined} />);

    const first = await screen.findByRole("region", { name: "Group 1" });
    const region = within(first).getByRole("listitem", { name: "Condition 1" });
    const created = within(first).getByRole("listitem", { name: "Condition 2" });
    expect(within(region).getByRole("combobox", { name: "Field" })).toHaveTextContent("Region");
    expect(within(region).getByRole("combobox", { name: "Condition" })).toHaveTextContent("is any of");
    expect(within(region).getByText("South")).toBeInTheDocument();
    expect(within(region).getByText("Archived")).toBeInTheDocument();
    expect(within(created).getByRole("combobox", { name: "Condition" })).toHaveTextContent(
      "in the last … days",
    );
    expect(within(created).getByRole("textbox", { name: "Value" })).toHaveValue("30");

    const groupsJoin = screen.getByRole("radiogroup", { name: "Groups are combined with" });
    expect(within(groupsJoin).getByRole("radio", { name: "Or" })).toHaveAttribute("aria-checked", "true");
    const second = screen.getByRole("region", { name: "Group 2" });
    expect(within(second).getByRole("combobox", { name: "Condition" })).toHaveTextContent("is empty");
    expect(within(second).queryByRole("textbox", { name: "Value" })).not.toBeInTheDocument();
  });

  it("only offers filterable fields", async () => {
    stubApi({});
    const user = userEvent.setup();
    renderWithApp(<Controlled initial={EMPTY_FILTER} onChange={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.click(screen.getByRole("combobox", { name: "Field" }));
    expect(screen.getByRole("option", { name: "Budget" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Notes" })).not.toBeInTheDocument();
  });

  it("edits rules, operators and connectors into FilterState JSON", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithApp(<Controlled initial={EMPTY_FILTER} onChange={onChange} />);

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    const firstRule = () =>
      within(screen.getByRole("region", { name: "Group 1" })).getByRole("listitem", { name: "Condition 1" });
    await choose(user, within(firstRule()).getByRole("combobox", { name: "Field" }), "Budget");
    await choose(user, within(firstRule()).getByRole("combobox", { name: "Condition" }), "between");
    await user.type(within(firstRule()).getByRole("textbox", { name: "From" }), "100");
    await user.type(within(firstRule()).getByRole("textbox", { name: "To" }), "250.5");

    await user.click(screen.getByRole("button", { name: "Add condition" }));
    const secondRule = within(screen.getByRole("region", { name: "Group 1" })).getByRole("listitem", {
      name: "Condition 2",
    });
    await choose(user, within(secondRule).getByRole("combobox", { name: "Field" }), "Email");
    await user.type(within(secondRule).getByRole("textbox", { name: "Value" }), "example.org");
    const rulesJoin = screen.getByRole("radiogroup", { name: "Conditions in this group are combined with" });
    await user.click(within(rulesJoin).getByRole("radio", { name: "Or" }));

    await user.click(screen.getByRole("button", { name: "Add group" }));
    const group2 = screen.getByRole("region", { name: "Group 2" });
    await choose(user, within(group2).getByRole("combobox", { name: "Field" }), "Created");
    await choose(user, within(group2).getByRole("combobox", { name: "Condition" }), "in the next … days");
    await user.type(within(group2).getByRole("textbox", { name: "Value" }), "14");

    expect(onChange).toHaveBeenLastCalledWith({
      connector: "and",
      groups: [
        {
          connector: "or",
          rules: [
            { field: "custom.budget", operator: "between", value: [100, 250.5] },
            { field: "email", operator: "contains", value: "example.org" },
          ],
        },
        { connector: "and", rules: [{ field: "createdAt", operator: "in_next_days", value: 14 }] },
      ],
    });

    await user.click(
      within(screen.getByRole("region", { name: "Group 2" })).getByRole("button", { name: "Remove group" }),
    );
    expect(screen.queryByRole("region", { name: "Group 2" })).not.toBeInTheDocument();
    expect(onChange.mock.lastCall?.[0].groups).toHaveLength(1);
  });
});

describe("FilterPopover", () => {
  it("applies only complete rules and clears", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onApply = vi.fn();
    renderWithApp(<FilterPopover fields={fields} value={EMPTY_FILTER} onApply={onApply} />);

    await user.click(await screen.findByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.type(screen.getByRole("textbox", { name: "Value" }), "  Ada ");
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onApply).toHaveBeenCalledWith({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "name", operator: "contains", value: "Ada" }] }],
    });

    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onApply).toHaveBeenLastCalledWith(EMPTY_FILTER);
  });
});

it("filters by the amount the person wrote", async () => {
  stubApi({});
  const onChange = vi.fn();
  renderWithApp(
    <Controlled
      initial={{
        connector: "and",
        groups: [{ connector: "and", rules: [{ field: "custom.budget", operator: "gt", value: "" }] }],
      }}
      onChange={onChange}
    />,
    { preferences: { numberFormat: "1.234,56" } },
  );
  await userEvent.type(await screen.findByRole("textbox", { name: "Value" }), "10.000");
  expect(onChange.mock.lastCall?.[0].groups[0].rules[0].value).toBe(10000);
});
