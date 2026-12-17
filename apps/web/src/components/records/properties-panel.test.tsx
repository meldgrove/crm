import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RecordFields, type EditableRecord } from "./properties-panel";
import { field, renderWithApp, stubApi } from "./test-utils";

const name = field({ key: "name", kind: "text", label: "Name" });
const child: EditableRecord = {
  id: "00000000-0000-4000-8000-000000000c01",
  version: 12,
  access: "manage",
  values: { name: "Acme Berlin" },
};
const parent: EditableRecord = {
  id: "00000000-0000-4000-8000-000000000c02",
  version: 3,
  access: "manage",
  values: { name: "Acme" },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Pages() {
  const [record, setRecord] = useState(child);
  return (
    <>
      <button type="button" onClick={() => setRecord(parent)}>
        Back
      </button>
      <RecordFields entityType="organization" record={record} fields={[name]} />
    </>
  );
}

it("saves with the version of the record shown, also after showing another one", async () => {
  const calls = stubApi({ [`PATCH /organizations/${parent.id}`]: () => ({ id: parent.id, version: 4 }) });
  const user = userEvent.setup();
  renderWithApp(<Pages />);

  await screen.findByRole("button", { name: /^Edit Name Acme Berlin/ });
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.click(await screen.findByRole("button", { name: /^Edit Name Acme$/ }));
  const input = screen.getByRole("textbox", { name: "Edit Name" });
  await user.clear(input);
  await user.type(input, "Acme e.V.{Enter}");

  await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
  expect(calls.find((call) => call.method === "PATCH")).toMatchObject({
    path: `/organizations/${parent.id}`,
    body: { version: 3 },
  });
});

it("keeps a detail draft at its original version when the same record refreshes", async () => {
  const user = userEvent.setup();
  const calls = stubApi({});
  let refresh: () => void;
  function Detail() {
    const [record, setRecord] = useState(child);
    refresh = () => setRecord({ ...child, version: 13, values: { name: "New name" } });
    return <RecordFields entityType="organization" record={record} fields={[name]} />;
  }
  renderWithApp(<Detail />);
  await user.click(await screen.findByRole("button", { name: /Edit Name Acme Berlin/ }));
  const input = screen.getByRole("textbox", { name: "Edit Name" });
  await user.clear(input);
  await user.type(input, "Draft");
  act(() => refresh());
  await user.keyboard("{Enter}");
  expect(input).toHaveValue("Draft");
  expect(screen.getByRole("alert")).toHaveTextContent(/Someone else changed this/);
  await user.click(screen.getByRole("button", { name: "Reload" }));
  expect(await screen.findByRole("button", { name: "Edit Name New name" })).toBeInTheDocument();
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
});
