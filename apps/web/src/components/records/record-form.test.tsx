import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { TooltipProvider } from "@meldgrove/ui/tooltip";
import { LocaleContext } from "@/i18n";
import { recordKeys } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { editContactRoute, newContactRoute } from "@/modules/contacts/contact-form";
import { editOrganizationRoute, newOrganizationRoute } from "@/modules/organizations/organization-form";
import { editDealRoute, newDealRoute } from "@/modules/deals/deal-form";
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
async function setup(type: (typeof types)[number], create = false) {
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
  const write = vi.fn<() => Response | Promise<Response>>(
    () => new Response(JSON.stringify({ error: { code: "conflict", message: "Changed" } }), { status: 409 }),
  );
  const calls = stubApi({
    ["GET " + path]: current,
    ["GET /metadata/" + type + "/fields"]: () => ({
      entityType: type,
      groups: [],
      fields: [field({ key: "custom.visit", kind: "datetime", label: "Visit", source: "custom" })],
    }),
    "GET /sharing/principals": () => [{ id, label: "New owner", principalType: "user" }],
    "GET /organizations/similar": () => ({ items: [] }),
    "GET /pipelines": () => [
      { isActive: true, id: "pi", name: "General", stages: [{ id: "st", name: "Open", kind: "open" }] },
    ],
    ["PATCH " + path]: write,
    ["POST /" + type + "s"]: write,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15000 } } });
  client.setQueryData(["me"], me);
  const router = createRouter({
    routeTree: appRoute.addChildren([
      editContactRoute,
      editOrganizationRoute,
      editDealRoute,
      newContactRoute,
      newOrganizationRoute,
      newDealRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [create ? "/" + type + "s/new" : path + "/edit"] }),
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
    router,
    write,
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

for (const create of [false, true]) {
  it.each(types)(
    `pauses the ${create ? "new" : "edit"} %s form until a refused save finishes`,
    async (type) => {
      const { write, visit } = await setup(type, create);
      const reply = Promise.withResolvers<Response>();
      write.mockReturnValueOnce(reply.promise);
      const key = type === "contact" ? "firstName" : type === "deal" ? "title" : "name";
      const input = document.getElementById(`${type}-${key}`)!;
      fireEvent.change(input, { target: { value: "Draft" } });
      save();
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(input).toBeDisabled();
      expect(visit).toBeDisabled();
      fireEvent.submit(input.closest("form")!);
      expect(write).toHaveBeenCalledOnce();
      reply.resolve(
        Response.json(
          { error: { code: "conflict", message: "Taken", fields: { [key]: ["Taken"] } } },
          { status: 409 },
        ),
      );
      await screen.findByText("Taken");
      expect(input).toBeEnabled();
      expect(input).toHaveValue("Draft");
      expect(input).toHaveFocus();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    },
  );
}

it("ignores an open picker and stays on the page the person chose during a save", async () => {
  const { write, router } = await setup("contact");
  const reply = Promise.withResolvers<Response>();
  write.mockReturnValueOnce(reply.promise);
  const input = screen.getByDisplayValue("Old");
  fireEvent.change(input, { target: { value: "Draft" } });
  const owner = document.getElementById("contact-ownerId")!;
  fireEvent.click(owner);
  const option = await screen.findByText("New owner");
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(option);
  expect(owner).not.toHaveTextContent("New owner");
  await act(() => router.navigate({ to: "/organizations/new", ignoreBlocker: true }));
  await act(async () => {
    reply.resolve(Response.json({ id, version: 8 }));
  });
  expect(router.state.location.pathname).toBe("/organizations/new");
});
