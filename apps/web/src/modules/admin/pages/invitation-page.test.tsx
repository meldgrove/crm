import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { InvitationInfo } from "@crm/shared/api/users";
import { InvitationPage } from "./invitation-page";

const TOKEN = "invite-token-0123456789";
const INFO: InvitationInfo = {
  name: "Kim Example",
  email: "kim@example.org",
  organizationName: "Example Friends",
  passwordLogin: true,
  sso: { enabled: false, name: "Single sign-on" },
  expiresAt: "2026-12-01T10:00:00.000Z",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function renderAt(path: string) {
  const root = createRootRoute();
  const invite = createRoute({
    getParentRoute: () => root,
    path: "/invite/$token",
    component: function Invite() {
      return <InvitationPage token={invite.useParams().token} />;
    },
  });
  const home = createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home page</p> });
  const login = createRoute({
    getParentRoute: () => root,
    path: "/login",
    component: () => <p>Sign-in page</p>,
  });
  const twoFactor = createRoute({
    getParentRoute: () => root,
    path: "/login/two-factor",
    component: () => <p>Second factor</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([invite, home, login, twoFactor]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("InvitationPage", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { ...navigator, language: "en-US" });
    // The router restores scroll positions; jsdom has no scrolling.
    window.scrollTo = () => undefined;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("sets a password, accepts the invitation and opens the app", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === `/api/v1/invitations/${TOKEN}` && (!init?.method || init.method === "GET"))
        return json(INFO);
      if (url === `/api/v1/invitations/${TOKEN}/accept`) return json({ ok: true, twoFactorRedirect: false });
      return json({ error: { code: "not_found", message: "Not found" } }, 404);
    });
    const router = await renderAt(`/invite/${TOKEN}`);

    expect(await screen.findByText("Join Example Friends")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("kim@example.org");
    const name = screen.getByLabelText("Your name");
    expect(name).toHaveValue("Kim Example");
    await user.clear(name);
    await user.type(name, "Kim E.");
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.type(screen.getByLabelText("Repeat password"), "a-long-passwore");
    expect(screen.getByText("The passwords don't match.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Activate account" })).toBeDisabled();

    await user.clear(screen.getByLabelText("Repeat password"));
    await user.type(screen.getByLabelText("Repeat password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Activate account" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    const accept = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/accept"))!;
    expect((accept[1] as RequestInit).method).toBe("POST");
    expect(JSON.parse(String((accept[1] as RequestInit).body))).toEqual({
      name: "Kim E.",
      password: "a-long-password",
    });
  });

  it("explains invalid or expired links", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: "not_found", message: "Gone" } }, 404));
    await renderAt(`/invite/${TOKEN}`);
    expect(await screen.findByText("Invitation not valid")).toBeInTheDocument();
    expect(screen.getByText(/invalid, was already used or has expired/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
  });

  it("offers single sign-on when password sign-in is off", async () => {
    fetchMock.mockResolvedValue(
      json({ ...INFO, passwordLogin: false, sso: { enabled: true, name: "Example ID" } }),
    );
    await renderAt(`/invite/${TOKEN}`);
    expect(await screen.findByRole("button", { name: "Continue with Example ID" })).toBeInTheDocument();
    expect(screen.getByText(/An administrator must link your Example ID account/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
  });

  it("shows the invitation in German for German browsers", async () => {
    vi.stubGlobal("navigator", { ...navigator, language: "de-DE" });
    fetchMock.mockResolvedValue(json(INFO));
    await renderAt(`/invite/${TOKEN}`);
    expect(await screen.findByText("Willkommen bei Example Friends")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Konto aktivieren" })).toBeInTheDocument();
  });
});
