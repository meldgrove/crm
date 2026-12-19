import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { Me } from "@crm/shared/api/me";
import type { Role } from "@crm/shared/roles";
import { Toaster } from "@meldgrove/ui/sonner";
import { meQuery } from "@/hooks/use-me";
import { stubApi, testMe } from "@/components/records/test-utils";
import { contactQuery } from "@/modules/contacts/api";
import { AppLayout } from "./app-layout";

const CONTACT = "66666666-6666-4666-8666-666666666666";

beforeAll(() => {
  // The frame's sidebar asks whether this is a phone.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

afterEach(() => vi.unstubAllGlobals());

/** The layout with stand-in pages: each shows its path as the heading. */
function renderAt(path: string, me: Me = testMe("member")) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(meQuery.queryKey, me);
  client.setQueryData(contactQuery(CONTACT).queryKey, { id: CONTACT, name: "Ada Example" } as never);
  const root = createRootRoute({ component: () => <Outlet /> });
  const app = createRoute({ getParentRoute: () => root, id: "app", component: AppLayout });
  const pages = [
    "/",
    "/contacts",
    "/contacts/$id",
    "/settings",
    "/admin/users",
    "/events",
    "/deals",
    "/mailings",
  ].map((page) => createRoute({ getParentRoute: () => app, path: page, component: () => <h1>{page}</h1> }));
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren(pages)]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  );
  return { client, router };
}

function meWith(role: Role, preferences: Partial<Me["preferences"]> = {}): Me {
  const me = testMe(role);
  return { ...me, preferences: { ...me.preferences, ...preferences } };
}

describe("AppLayout", () => {
  it("shows the navigation as text and where the page sits", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    renderAt(`/contacts/${CONTACT}`);
    expect(await screen.findByRole("heading", { name: "/contacts/$id" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Overview",
      "Contacts",
      "Organizations",
      "Deals",
      "Events",
      "Forms",
      "Segments",
      "Mailings",
      "Emails",
    ]);
    expect(within(nav).getByRole("link", { name: "Contacts" })).toHaveAttribute("aria-current", "page");
    expect(nav.querySelector("svg")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the administration" })).toBeNull();

    const crumbs = screen.getByRole("navigation", { name: "Breadcrumbs" });
    const parent = within(crumbs).getByRole("link", { name: "Contacts" });
    expect(parent).toHaveAttribute("href", "/contacts");
    // Only the sidebar item is the current page, not the breadcrumb that leads back.
    expect(parent).not.toHaveAttribute("aria-current");
    expect(within(crumbs).getByText("Ada Example")).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "CRM" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: /^Notifications/ })).toBeInTheDocument();
  });

  it("keeps Segments when Events, Mailings and Deals are off", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    renderAt("/", {
      ...meWith("member"),
      modules: { events: false, automation: true, deals: false, mailings: false },
    });
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Segments" })).toBeInTheDocument();
    for (const name of ["Events", "Mailings", "Deals"])
      expect(within(nav).queryByRole("link", { name })).toBeNull();
  });

  it.each(["/events", "/deals", "/mailings"])(
    "redirects disabled %s links to the home page",
    async (path) => {
      stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
      const { router } = renderAt(path, {
        ...meWith("member"),
        modules: { events: false, automation: true, deals: false, mailings: false },
      });
      expect(await screen.findByRole("heading", { name: "/" })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/");
    },
  );

  it("switches sidebars and returns to a filtered page", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    const user = userEvent.setup();
    const path = "/contacts?q=Ada&page=2";
    const { router } = renderAt(path, meWith("admin", { locale: "de" }));
    const main = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    expect(within(main).queryByText("Benutzer")).toBeNull();
    await user.click(screen.getByRole("link", { name: "Verwaltung öffnen" }));
    const admin = await screen.findByRole("navigation", { name: "Verwaltung" });
    expect(within(admin).getByText("Benutzer")).toBeVisible();
    expect(within(admin).queryByText("Kontakte")).toBeNull();
    await user.click(screen.getByRole("link", { name: "Zurück zu CRM" }));
    await screen.findByRole("heading", { name: "/contacts" });
    expect(router.state.location.search).toEqual({ q: "Ada", page: 2 });
  });

  it("shows Administration to administrators", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    renderAt("/admin/users", meWith("admin"));
    const nav = await screen.findByRole("navigation", { name: "Administration" });
    expect(screen.getByRole("link", { name: "Close the administration" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Suppressions" })).toBeInTheDocument();
    for (const name of ["Webhooks", "Audit log", "API keys", "Email accounts"])
      expect(within(nav).queryByRole("link", { name })).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Users" })).toHaveAttribute("aria-current", "page");
    expect(
      within(screen.getByRole("navigation", { name: "Breadcrumbs" })).getByText("Users"),
    ).toBeInTheDocument();
  });

  it("shows operational settings alongside user management for superadmins", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    renderAt("/admin/users", meWith("superadmin"));
    const nav = await screen.findByRole("navigation", { name: "Administration" });
    for (const name of ["Users", "Webhooks", "Audit log", "API keys", "Email accounts"])
      expect(within(nav).getByRole("link", { name })).toBeInTheDocument();
  });

  it("finds records with the search and opens them", async () => {
    const calls = stubApi({
      "GET /notifications/unread-count": () => ({ unreadCount: 0 }),
      "GET /search": () => ({
        results: [{ type: "contact", id: CONTACT, title: "Ada Example", subtitle: "ada@example.org" }],
      }),
    });
    const user = userEvent.setup();
    const { router } = renderAt("/");
    await screen.findByRole("heading", { name: "/" });
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search CRM…" });
    await user.type(within(dialog).getByRole("combobox"), "ada");
    const option = await within(dialog).findByRole("option", { name: /Ada Example · ada@example\.org/ });
    expect(option).toHaveTextContent("Contact");
    expect(calls.find((call) => call.path === "/search")!.url.searchParams.get("q")).toBe("ada");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/contacts/${CONTACT}`));
  });

  it("saves the appearance from the user menu with the person's preferences", async () => {
    const calls = stubApi({
      "GET /notifications/unread-count": () => ({ unreadCount: 0 }),
      "PATCH /me": () => meWith("member", { theme: "dark" }),
    });
    const user = userEvent.setup();
    const { client } = renderAt("/");
    await user.click(await screen.findByRole("button", { name: /^Robin Example/ }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Appearance",
      "Settings",
      "Keyboard shortcutsCtrl /",
      "Sign out",
    ]);
    expect(screen.getByRole("menuitem", { name: "Settings" })).toHaveAttribute(
      "href",
      "/settings?tab=preferences",
    );
    await user.click(screen.getByRole("menuitem", { name: "Appearance" }));
    // A plain click: Radix closes a sub-menu on jsdom's pointer events before the item sees them.
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    await waitFor(() => expect(client.getQueryData<Me>(meQuery.queryKey)!.preferences.theme).toBe("dark"));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")).toBeDefined());
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({ preferences: { theme: "dark" } });
  });

  it("puts the appearance back when saving it fails", async () => {
    stubApi({
      "GET /notifications/unread-count": () => ({ unreadCount: 0 }),
      "PATCH /me": () =>
        new Response(JSON.stringify({ error: { code: "internal_error", message: "Try again later" } }), {
          status: 500,
        }),
    });
    const user = userEvent.setup();
    const { client } = renderAt("/");
    await user.click(await screen.findByRole("button", { name: /^Robin Example/ }));
    await user.click(screen.getByRole("menuitem", { name: "Appearance" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    expect(await screen.findByText("Try again later")).toBeInTheDocument();
    expect(client.getQueryData<Me>(meQuery.queryKey)!.preferences.theme).toBe("light");
  });

  it("speaks the person's language, in the frame too", async () => {
    stubApi({ "GET /notifications/unread-count": () => ({ unreadCount: 0 }) });
    renderAt("/settings", meWith("member", { locale: "de" }));
    const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    expect(within(nav).getByRole("link", { name: "Übersicht" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Kontakte" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: "Navigationspfad" })).getByText("Kontoeinstellungen"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Seitenleiste ein- oder ausblenden" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("de");
  });
});
