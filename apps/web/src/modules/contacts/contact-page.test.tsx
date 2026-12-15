import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { Contact } from "@crm/shared/api/contacts";
import { stubApi, testMe } from "@/components/records/test-utils";
import { queryClient } from "@/lib/query";
import { ThemeProvider } from "@/lib/theme";
import { router } from "@/router";

const ADA = "00000000-0000-4000-8000-0000000000c1";
const GRACE = "00000000-0000-4000-8000-0000000000c2";

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const contact = (id: string, name: string) =>
  ({
    id,
    name,
    organizations: [],
    emailStatus: "active",
    email: null,
    tags: [],
    customFields: {},
    owner: null,
    team: null,
    access: "write",
    version: 1,
    deletedAt: null,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
  }) as unknown as Contact;

it("never shows a note begun on one contact at another contact", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  stubApi({
    "GET /me": () => testMe(),
    [`GET /contacts/${ADA}`]: () => contact(ADA, "Ada Example"),
    [`GET /contacts/${GRACE}`]: () => contact(GRACE, "Grace Example"),
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
    "GET /activities": () => ({ items: [], nextCursor: null }),
  });
  const open = (id: string) =>
    act(() => router.navigate({ to: "/contacts/$id", params: { id }, search: { tab: "timeline" } }));
  await open(ADA);
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Ada Example" });
  await open(GRACE);
  await screen.findByRole("heading", { name: "Grace Example" });
  await user.type(screen.getByLabelText("Text"), "Call back on Monday");

  // Ada's page is still cached: it opens without a loading state in between.
  act(() => router.history.back());
  await user.click(await screen.findByRole("button", { name: "Leave without saving" }));
  expect(await screen.findByRole("heading", { name: "Ada Example" })).toBeInTheDocument();
  expect(screen.getByLabelText("Text")).toHaveValue("");
});
