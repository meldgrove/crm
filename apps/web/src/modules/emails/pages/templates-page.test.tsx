import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EmailTemplate } from "@crm/shared/api/email-templates";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { TemplatesPage } from "./templates-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("leaves a table in a template alone when only its name is changed", async () => {
  const template = {
    id: "00000000-0000-4000-8000-0000000000f1",
    name: "Opening hours",
    category: null,
    team: null,
    subject: "We are open",
    bodyHtml: "<table><tbody><tr><td>Mo</td><td>10:00</td></tr></tbody></table>",
    access: "manage",
    updatedAt: "2026-11-01T10:00:00.000Z",
  } as unknown as EmailTemplate;
  const calls = stubApi({
    "GET /email-templates": () => ({ items: [template], total: 1, page: 1, pageSize: 50 }),
    "GET /email-templates/categories": () => ({ categories: [] }),
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
    [`PATCH /email-templates/${template.id}`]: () => template,
  });
  renderWithApp(<TemplatesPage search={{}} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Opening hours" }));
  expect(await screen.findByRole("button", { name: "Edit anyway" })).toBeInTheDocument();
  await user.type(screen.getByLabelText(/^Name/), " 2027");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
  expect(calls.find((call) => call.method === "PATCH")!.body).toMatchObject({
    name: "Opening hours 2027",
    bodyHtml: template.bodyHtml,
  });
});
