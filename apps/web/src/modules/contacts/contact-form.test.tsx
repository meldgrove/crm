import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { ContactForm } from "./contact-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("moves to the organization when the server refuses it", async () => {
  stubApi({
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
    "POST /contacts": () =>
      new Response(
        JSON.stringify({
          error: {
            code: "validation",
            message: "Check the form",
            fields: { organizations: ["Choose an organization you can see"] },
          },
        }),
        { status: 422 },
      ),
  });
  const user = userEvent.setup();
  renderWithApp(<ContactForm />);
  await user.type(await screen.findByLabelText("First name"), "Ada");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Choose an organization you can see")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText("Organization")).toHaveFocus());
});
