import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { TooltipProvider } from "@meldgrove/ui/tooltip";
import { LocaleContext } from "@/i18n";
import { recordKeys } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { editContactRoute } from "@/modules/contacts/contact-form";
import { editOrganizationRoute } from "@/modules/organizations/organization-form";
import { editDealRoute } from "@/modules/deals/deal-form";
import { testMe, stubApi, field } from "./test-utils";

vi.mock("@/routes/app", async () => ({
  appRoute: (await import("@tanstack/react-router")).createRootRoute(),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const id = "00000000-0000-4000-8000-000000000a11";
const types = ["contact", "organization", "deal"] as const;
async function setup(type: (typeof types)[number]) {
  const me = testMe();
  me.preferences.timeZone = "Europe/Paris";
  const path = "/" + type + "s/" + id;
  const record = {
    version: 7,
    id,
    name: "Old",
    firstName: "Old",
    title: "Old",
    additionalEmails: [],
    access: "manage",
    customFields: { visit: "2026-03-26T14:00:00.000Z" },
    pipelineId: "pi",
    stageId: "st",
    currency: "EUR",
  };
  const current = vi.fn<() => typeof record | Response>(() => record);
  const calls = stubApi({
    ["GET " + path]: current,
    ["GET /metadata/" + type + "/fields"]: () => ({
      entityType: type,
      groups: [],
      fields: [field({ key: "custom.visit", kind: "datetime", label: "Visit", source: "custom" })],
    }),
    "GET /organizations/similar": () => ({ items: [] }),
    "GET /pipelines": () => [
      { isActive: true, id: "pi", name: "General", stages: [{ id: "st", name: "Open", kind: "open" }] },
    ],
    ["PATCH " + path]: () =>
      new Response(JSON.stringify({ error: { code: "conflict", message: "Changed" } }), { status: 409 }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15000 } } });
  client.setQueryData(["me"], me);
  const router = createRouter({
    routeTree: appRoute.addChildren([editContactRoute, editOrganizationRoute, editDealRoute]),
    history: createMemoryHistory({ initialEntries: [path + "/edit"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <LocaleContext.Provider value="en">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </LocaleContext.Provider>
    </QueryClientProvider>,
  );
  const visit = await screen.findByLabelText("Visit");
  const next = { ...record, version: 8, name: "New", title: "New", firstName: "New" };
  return {
    current,
    visit,
    patches: () => calls.filter((c) => c.method === "PATCH"),
    refresh: async () => {
      current.mockReturnValue(next);
      await act(() => client.refetchQueries({ queryKey: recordKeys.detail(type, id) }));
    },
  };
}

const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

it.each(types)("keeps a dirty %s draft until a successful explicit reload", async (type) => {
  const { refresh, current, patches } = await setup(type);
  fireEvent.change(screen.getByDisplayValue("Old"), { target: { value: "Draft" } });
  await refresh();
  const reload = await screen.findByRole("button", { name: "Reload" });
  expect(screen.getByDisplayValue("Draft")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  current.mockReturnValueOnce(new Response(null, { status: 500 }));
  fireEvent.click(reload);
  await waitFor(() => expect(current).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(reload).toBeEnabled());
  expect(screen.getByDisplayValue("Draft")).toBeInTheDocument();
  expect(patches()).toHaveLength(0);
  fireEvent.click(reload);
  const fresh = await screen.findByDisplayValue("New");
  fireEvent.change(fresh, { target: { value: "Edited" } });
  save();
  await screen.findByRole("button", { name: "Reload" });
  expect(patches()[0]?.body).toMatchObject({
    version: 8,
    [type === "contact" ? "firstName" : type === "deal" ? "title" : "name"]: "Edited",
  });
  expect(screen.getByDisplayValue("Edited")).toBeInTheDocument();
});

it("adopts a refresh before typing and submits the new version", async () => {
  const { refresh, patches } = await setup("contact");
  await refresh();
  const name = await screen.findByDisplayValue("New");
  fireEvent.change(name, { target: { value: "Edited" } });
  save();
  await screen.findByRole("button", { name: "Reload" });
  expect(patches()[0]?.body).toEqual({ version: 8, firstName: "Edited" });
});

it.each(types)("blocks a skipped time but allows an explicit clear in the %s form", async (type) => {
  const { visit, patches } = await setup(type);
  fireEvent.change(visit, { target: { value: "2026-03-29T02:30" } });
  save();
  expect(screen.getByText(/time doesn't exist/i)).toBeInTheDocument();
  expect(visit).toHaveValue("2026-03-29T02:30");
  expect(patches()).toHaveLength(0);
  fireEvent.change(visit, { target: { value: "" } });
  save();
  await screen.findByRole("button", { name: "Reload" });
  expect(patches()[0]?.body).toEqual({ version: 7, customFields: { visit: null } });
});
