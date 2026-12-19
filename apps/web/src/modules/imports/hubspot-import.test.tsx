import { afterEach, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { HubSpotImport } from "./hubspot-import";

afterEach(() => vi.unstubAllGlobals());

it("says that an import is paused, and lets people stop it", async () => {
  stubApi({
    "GET /hubspot/imports/latest": () => ({
      id: "run",
      hubId: "42",
      started: "2026-03-01T10:00:00Z",
      stage: "contacts",
      waitingSince: "2026-03-01T10:05:00Z",
      created: 2,
      matched: 1,
      review: 0,
      issues: [],
    }),
  });
  renderWithApp(<HubSpotImport />, { role: "admin" });
  expect(await screen.findByRole("status")).toHaveTextContent("Import paused");
  expect(screen.getByText(/may have to sign in again/)).toBeInTheDocument();
  expect(screen.queryByText("Importing contacts")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Stop import" })).toBeEnabled();
});

it("keeps input on failure, submits only selected extras, and shows review links", async () => {
  const user = userEvent.setup();
  const report = {
    id: "run",
    hubId: "42",
    started: "2026-03-01T10:00:00Z",
    stage: "completed",
    waitingSince: null,
    created: 2,
    matched: 1,
    review: 1,
    reconciliation: {
      companies: { created: 1, matched: 0, skipped: 1, duplicates: 1, suppressed: 0 },
      contacts: { created: 1, matched: 1, skipped: 0, duplicates: 0, suppressed: 1 },
    },
    issues: [
      { object: "companies", sourceId: "100", reason: "ambiguous", fields: [], candidates: ["example-id"] },
    ],
  };
  let started = false;
  let attempt = 0;
  const calls = stubApi({
    "GET /hubspot/imports/latest": () => (started ? report : null),
    "POST /hubspot/properties": () =>
      ++attempt === 1
        ? Response.json(
            { error: { message: "Check token", fields: { token: ["Missing permissions"] } } },
            { status: 422 },
          )
        : {
            hubId: "42",
            contacts: [
              { name: "level", label: "Membership level" },
              { name: "unselected", label: "Special interests" },
            ],
            companies: [{ name: "region", label: "Region" }],
          },
    "POST /hubspot/imports": () => {
      started = true;
      return { ...report, stage: "companies", review: 0, issues: [] };
    },
  });
  renderWithApp(<HubSpotImport />, { role: "admin" });
  await user.click(await screen.findByText("Set up import"));
  const token = screen.getByLabelText("HubSpot private app token");
  await user.type(token, "private-test-token");
  await user.click(screen.getByText("Load properties"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Missing permissions");
  expect(token).toHaveValue("private-test-token");
  await user.click(screen.getByText("Load properties"));
  await user.type(await screen.findByRole("searchbox", { name: /contact properties/ }), "member");
  expect(screen.queryByText("Special interests")).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: /Membership level/ }));
  await user.click(screen.getByRole("checkbox", { name: /Region/ }));
  await user.click(screen.getByText("Import companies and contacts"));
  expect(await screen.findByText("2 created · 1 matched · 1 to review")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Download reconciliation report" })).toBeEnabled();
  expect(screen.getByText(/1 skipped \(1 possible duplicates/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Company #100" })).toHaveAttribute(
    "href",
    "https://app.hubspot.com/contacts/42/record/0-2/100",
  );
  expect(screen.getByRole("link", { name: "CRM record 1" })).toHaveAttribute(
    "href",
    "/organizations/example-id",
  );
  expect(calls.find((c) => c.path === "/hubspot/imports")?.body).toEqual({
    token: "private-test-token",
    hubId: "42",
    contacts: ["level"],
    companies: ["region"],
  });
});
