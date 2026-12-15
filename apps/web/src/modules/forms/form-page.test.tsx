import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { Form } from "@crm/shared/api/forms";
import { stubApi, testMe } from "@/components/records/test-utils";
import { queryClient } from "@/lib/query";
import { ThemeProvider } from "@/lib/theme";
import { router } from "@/router";

const SURVEY = "00000000-0000-4000-8000-0000000000f1";
const SIGNUP = "00000000-0000-4000-8000-0000000000f2";

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const form = (id: string, title: string) =>
  ({
    id,
    title,
    description: null,
    slug: title.toLowerCase(),
    status: "draft",
    locale: "en",
    contactMode: "none",
    captcha: false,
    owner: null,
    team: null,
    access: "manage",
    submissionCount: 0,
    lastSubmissionAt: null,
    publicUrl: `https://crm.example.org/public/forms/${title.toLowerCase()}`,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    fields: [
      { id: "q1", type: "text", label: `${title} question`, description: null, required: false, options: [] },
    ],
    removedFields: [],
    contactMapping: {},
    contactTags: [],
    successMessage: null,
  }) as unknown as Form;

it("never shows the unsaved edits of one form in another form", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  stubApi({
    "GET /me": () => testMe(),
    [`GET /forms/${SURVEY}`]: () => form(SURVEY, "Survey"),
    [`GET /forms/${SIGNUP}`]: () => form(SIGNUP, "Signup"),
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
  });
  const open = (id: string, tab?: "settings") =>
    act(() => router.navigate({ to: "/forms/$id", params: { id }, search: { tab } }));
  await open(SURVEY, "settings");
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  const user = userEvent.setup();
  await screen.findByRole("heading", { level: 1, name: "Survey" });
  await open(SIGNUP, "settings");
  await screen.findByRole("heading", { level: 1, name: "Signup" });
  const title = screen.getByRole("textbox", { name: "Title" });
  await user.clear(title);
  await user.type(title, "Signup for spring");
  act(() => void router.navigate({ to: ".", search: {} }));
  await user.click(await screen.findByRole("button", { name: "Remove Signup question" }));

  // The other form is still cached: it opens without a loading state in between.
  act(() => void router.navigate({ to: "/forms/$id", params: { id: SURVEY }, search: {} }));
  await user.click(await screen.findByRole("button", { name: "Leave without saving" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Survey" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove Survey question" })).toBeInTheDocument();
  await open(SURVEY, "settings");
  expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Survey");
});
