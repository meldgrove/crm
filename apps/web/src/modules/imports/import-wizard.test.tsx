import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ImportFields, ImportResult } from "@crm/shared/api/imports";
import { renderWithApp, stubApi, type ApiCall } from "@/components/records/test-utils";
import { ImportWizard } from "./import-wizard";

const fields: ImportFields = {
  type: "contact",
  requiredGroups: [["firstName", "lastName"]],
  duplicates: "email",
  fields: [
    {
      id: "firstName",
      label: "First name",
      source: "core",
      format: "text",
      required: false,
      example: "Text",
    },
    { id: "lastName", label: "Last name", source: "core", format: "text", required: false, example: "Text" },
    {
      id: "email",
      label: "Email",
      source: "core",
      format: "email",
      required: false,
      example: "ada@example.org",
    },
    { id: "ownerId", label: "Owner", source: "core", format: "user_email", required: false, example: "x" },
    {
      id: "custom.joined",
      label: "Joined",
      source: "custom",
      format: "date",
      required: false,
      example: "2026-03-31",
    },
  ],
};

const csv =
  "Vorname,Last Name,E-Mail,Joined,Shoe size\nAda,Moreno,ada@example.org,2026-01-01,38\nBob,,bob@example.org,01.02.2026,44\n";

function review(call: ApiCall): ImportResult {
  const body = call.body as { mapping: Record<string, string> };
  expect(body.mapping).toEqual({
    Vorname: "firstName",
    "Last Name": "lastName",
    "E-Mail": "email",
    Joined: "custom.joined",
  });
  return {
    created: 0,
    updated: 0,
    unchanged: 0,
    duplicates: 0,
    errors: 1,
    results: [
      { row: 1, status: "valid", keys: ["email:ada@example.org"] },
      {
        row: 2,
        status: "error",
        message: "Use a date as YYYY-MM-DD",
        fields: { "custom.joined": ["Use a date as YYYY-MM-DD"] },
      },
    ],
  };
}

describe("ImportWizard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps columns automatically, reviews, and imports the valid rows", async () => {
    const user = userEvent.setup();
    const calls = stubApi({
      "GET /imports/contact/fields": () => fields,
      "POST /imports/contact/review": review,
      "POST /imports/runs": () => ({ id: "00000000-0000-4000-8000-0000000000f1", status: "running" }),
      "POST /imports/contact/commit": () => ({
        created: 1,
        duplicates: 0,
        errors: 0,
        results: [{ row: 1, status: "created", id: "00000000-0000-4000-8000-0000000000c1" }],
      }),
      "POST /imports/runs/00000000-0000-4000-8000-0000000000f1/finish": () => ({ status: "completed" }),
    });
    renderWithApp(<ImportWizard open onOpenChange={() => undefined} />, { role: "admin" });

    await user.upload(
      await screen.findByLabelText("CSV file"),
      new File([csv], "members.csv", { type: "text/csv" }),
    );
    expect(await screen.findByText("members.csv: 2 rows, 5 columns")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));

    // Columns are mapped by label, id and common names; the unknown one is skipped.
    expect(await screen.findByRole("combobox", { name: "Field for column Vorname" })).toHaveTextContent(
      "First name",
    );
    expect(screen.getByRole("combobox", { name: "Field for column E-Mail" })).toHaveTextContent("Email");
    expect(screen.getByRole("combobox", { name: "Field for column Joined" })).toHaveTextContent("Joined");
    expect(screen.getByRole("combobox", { name: "Field for column Shoe size" })).toHaveTextContent(
      "Don't import",
    );
    expect(screen.getByText(/Expects: a date as YYYY-MM-DD/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review rows" }));
    expect(await screen.findByText("1 valid · 0 duplicates · 1 errors")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Review of each row" });
    expect(within(table).getByText("Joined: Use a date as YYYY-MM-DD")).toBeInTheDocument();
    const reviewCall = calls.find((call) => call.path === "/imports/contact/review")!;
    // Only mapped columns are sent.
    expect((reviewCall.body as { rows: unknown[] }).rows[1]).toEqual({
      row: 2,
      values: { Vorname: "Bob", "Last Name": "", "E-Mail": "bob@example.org", Joined: "01.02.2026" },
    });

    await user.click(screen.getByRole("button", { name: "Import 1 valid row" }));
    expect(await screen.findByText("Import finished")).toBeInTheDocument();
    expect(screen.getByText("1 created · 0 skipped as duplicates · 1 not imported")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download report" })).toBeEnabled();
    const start = calls.find((call) => call.method === "POST" && call.path === "/imports/runs")!;
    expect(start.body).toEqual({
      type: "contact",
      fileName: "members.csv",
      totalRows: 2,
      errorRows: 1,
      duplicateRows: 0,
    });
    const commit = calls.find((call) => call.path === "/imports/contact/commit")!;
    expect(commit.body).toMatchObject({
      runId: "00000000-0000-4000-8000-0000000000f1",
      rows: [{ row: 1, values: { Vorname: "Ada" } }],
    });
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/finish"))).toBe(true));
  });

  it("keeps the review until a column for the name is mapped", async () => {
    const user = userEvent.setup();
    stubApi({ "GET /imports/contact/fields": () => fields });
    renderWithApp(<ImportWizard open onOpenChange={() => undefined} />, { role: "admin" });
    await user.upload(
      await screen.findByLabelText("CSV file"),
      new File(["E-Mail\na@example.org\n"], "a.csv"),
    );
    await user.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByText("Map a column to First name or Last name.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review rows" })).toBeDisabled();
  });

  it("requires a source and permanent ID, shows the preview and submits its token", async () => {
    const user = userEvent.setup();
    const id = "00000000-0000-4000-8000-0000000000c1";
    const reviewToken = "a".repeat(64);
    const calls = stubApi({
      "GET /imports/runs": () => ({ items: [] }),
      "GET /imports/contact/fields": (call) =>
        call.url.searchParams.has("repeat")
          ? {
              ...fields,
              requiredGroups: [],
              fields: [
                ...fields.fields,
                { id: "externalId", label: "Record ID", required: true, source: "core", format: "text" },
              ],
            }
          : fields,
      "POST /imports/contact/review": () => ({
        results: [
          {
            row: 1,
            status: "update",
            changes: { firstName: ["Sam", "Lee"] },
            keys: ["id:001"],
            id,
            reviewToken,
          },
        ],
      }),
      "POST /imports/runs": () => ({ id }),
      "POST /imports/contact/commit": () => ({ results: [{ row: 1, status: "updated", id }] }),
      [`POST /imports/runs/${id}/finish`]: () => ({ status: "completed" }),
    });
    renderWithApp(<ImportWizard open onOpenChange={() => undefined} />, { role: "admin" });
    await user.click(await screen.findByRole("checkbox", { name: /source ID/ }));
    await user.upload(
      screen.getByLabelText("CSV file"),
      new File(["Record ID,First name\n001,Lee"], "team.csv"),
    );
    const next = screen.getByRole("button", { name: "Next" });
    expect(next).toBeDisabled();
    await user.type(screen.getByLabelText("Source"), "sheet");
    await user.click(next);
    expect(await screen.findByRole("combobox", { name: "Field for column Record ID" })).toHaveTextContent(
      "Record ID",
    );
    await user.click(screen.getByRole("button", { name: "Review rows" }));
    expect(await screen.findByText("First name · Sam → Lee")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Import 1 valid row" }));
    expect(
      await screen.findByText("0 created · 1 updated · 0 unchanged · 0 not imported"),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith("/commit"))?.body).toMatchObject({
      runId: id,
      source: "sheet",
      mapping: { "Record ID": "externalId" },
      rows: [{ row: 1, reviewToken }],
    });
  });

  it("explains files it can't read", async () => {
    const user = userEvent.setup();
    stubApi({ "GET /imports/contact/fields": () => fields });
    renderWithApp(<ImportWizard open onOpenChange={() => undefined} />, { role: "admin" });
    await user.upload(await screen.findByLabelText("CSV file"), new File(["Name,Name\n1,2\n"], "b.csv"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Two columns are named “Name”.");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
});
