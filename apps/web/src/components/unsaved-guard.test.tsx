import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { ContactForm } from "@/modules/contacts/contact-form";
import { stubApi, testMe, type ApiCall } from "@/components/records/test-utils";
import { LocaleContext } from "@/i18n";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { holdEndedSession, mayLeave, resumeSession } from "@/lib/unsaved";
import { UnsavedGuard } from "./unsaved-guard";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const LEAVE = "Leave without saving?";
const ENDED = "Your session ended";

type StubRoutes = Parameters<typeof stubApi>[0];

const reload = vi.fn();
const signInPage = vi.fn();
let history: RouterHistory;

afterEach(() => {
  cleanup();
  history.destroy();
  resumeSession();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setUnauthorizedHandler(() => undefined);
});

/** The app's frame with a page that has a form, and others to go to. */
async function openPage(page: ReactNode, routes: StubRoutes = {}) {
  let me = testMe();
  let signedOut = false;
  const unauthorized = () =>
    new Response(JSON.stringify({ error: { code: "unauthorized", message: "Sign in to continue" } }), {
      status: 401,
    });
  const guarded: StubRoutes = Object.fromEntries(
    Object.entries<StubRoutes[string]>({
      "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
      "GET /activities": () => ({ items: [], nextCursor: null }),
      "GET /background": () => ({ ok: true }),
      "GET /me": () => me,
      ...routes,
    }).map(([key, handler]) => [key, (call: ApiCall) => (signedOut ? unauthorized() : handler(call))]),
  );
  const calls = stubApi(guarded);
  // As in main.tsx.
  setUnauthorizedHandler(() => {
    if (!holdEndedSession()) signInPage();
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["me"], me);
  function Background() {
    useQuery({ queryKey: ["background"], queryFn: () => api.get("/background") });
    return null;
  }
  const root = createRootRoute({
    component: () => (
      <>
        <Link to="/other">Elsewhere</Link>
        <Background />
        <Outlet />
        <UnsavedGuard />
      </>
    ),
  });
  const route = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  // The browser's own history: it also asks before the tab closes.
  window.history.pushState(null, "", "/start");
  window.history.pushState(null, "", "/form");
  history = createBrowserHistory();
  const router = createRouter({
    routeTree: root.addChildren([
      route("/start", () => <p>Start page</p>),
      route("/form", () => <>{page}</>),
      route("/other", () => <p>Other page</p>),
      route("/contacts/$id", () => <p>The contact</p>),
    ]),
    history,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <LocaleContext.Provider value="en">
        <RouterProvider router={router} />
      </LocaleContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByText("Elsewhere");
  return {
    user: userEvent.setup(),
    router,
    queryClient,
    calls,
    endSession: () => {
      signedOut = true;
    },
    signIn: (userId = me.user.id) => {
      signedOut = false;
      me = { ...me, user: { ...me.user, id: userId } };
    },
    backgroundRead: () => act(() => queryClient.invalidateQueries({ queryKey: ["background"] })),
    /** As on the focus of the window, once the cached person is a minute old. */
    readMe: () => act(() => queryClient.invalidateQueries({ queryKey: ["me"] })),
    closeTab: () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

const note = <RecordTimeline entityType="contact" entityId={CONTACT} canWrite />;

describe("leaving a page with unsaved text", () => {
  it("asks first; staying keeps the text, leaving drops it", async () => {
    const { user, router } = await openPage(note);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    await user.click(screen.getByText("Elsewhere"));
    expect(await screen.findByText(LEAVE)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByText(LEAVE)).not.toBeInTheDocument());
    expect(screen.getByLabelText("Text")).toHaveValue("Half a note");

    act(() => router.history.back());
    expect(await screen.findByText(LEAVE)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Start page")).toBeInTheDocument();
  });

  it("asks when a tab of the record page would close the note", async () => {
    const { user, router } = await openPage(note);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    act(() => void router.navigate({ to: "/form", search: { page: 2 } as never }));
    await waitFor(() => expect(router.state.location.searchStr).toBe("?page=2"));
    expect(screen.queryByText(LEAVE)).not.toBeInTheDocument();
    act(() => void router.navigate({ to: "/form", search: { tab: "overview" } as never }));
    expect(await screen.findByText(LEAVE)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stay" }));
  });

  it("does not ask without text, or once it was deleted again", async () => {
    const { user } = await openPage(note);
    const text = await screen.findByLabelText("Text");
    await user.type(text, "x");
    await user.clear(text);
    await user.click(screen.getByText("Elsewhere"));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
  });

  it("does not ask after saving", async () => {
    const { user, calls } = await openPage(<ContactForm />, {
      "POST /contacts": ({ body }) => ({ ...(body as object), id: CONTACT }),
    });
    await user.type(await screen.findByLabelText("First name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("The contact")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(screen.queryByText(LEAVE)).not.toBeInTheDocument();
  });

  it("makes the browser ask before the tab closes", async () => {
    const { user, closeTab } = await openPage(note);
    expect(closeTab()).toBe(false);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    expect(closeTab()).toBe(true);
  });

  it("asks before signing out", async () => {
    const { user } = await openPage(note);
    await expect(mayLeave()).resolves.toBe(true);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    let answer: Promise<boolean>;
    act(() => {
      answer = mayLeave();
    });
    await user.click(await screen.findByRole("button", { name: "Stay" }));
    await expect(answer!).resolves.toBe(false);
    act(() => {
      answer = mayLeave();
    });
    await user.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await expect(answer!).resolves.toBe(true);
  });
});

describe("a session that ends while text is unsaved", () => {
  it("goes to the sign-in page as before when nothing is typed", async () => {
    const { endSession, backgroundRead } = await openPage(note);
    await screen.findByLabelText("Text");
    endSession();
    await backgroundRead();
    expect(signInPage).toHaveBeenCalled();
    expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
  });

  it("keeps the text under a dialog, and goes on once the same person signed in again", async () => {
    const { user, endSession, signIn, backgroundRead } = await openPage(note);
    const text = await screen.findByLabelText("Text");
    await user.type(text, "Half a note");
    endSession();
    await backgroundRead();

    const dialog = await screen.findByRole("alertdialog", { name: ENDED });
    expect(signInPage).not.toHaveBeenCalled();
    expect(text).toBeInTheDocument();
    expect(text.closest("[inert]")).not.toBeNull();
    expect(dialog.closest("[inert]")).toBeNull();
    const link = screen.getByRole("link", { name: /Sign in/ });
    expect(link).toHaveAttribute("href", "/login");
    expect(link).toHaveAttribute("target", "_blank");

    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("You are not signed in yet.")).toBeInTheDocument();

    signIn();
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.queryByText(ENDED)).not.toBeInTheDocument());
    expect(text.closest("[inert]")).toBeNull();
    expect(text).toHaveValue("Half a note");
    expect(reload).not.toHaveBeenCalled();
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Half a note");
  });

  it("keeps the form when the save itself is refused", async () => {
    let refuse = true;
    const { user, calls } = await openPage(<ContactForm />, {
      "POST /contacts": ({ body }) =>
        refuse
          ? new Response(JSON.stringify({ error: { code: "unauthorized", message: "Sign in" } }), {
              status: 401,
            })
          : { ...(body as object), id: CONTACT },
    });
    await user.type(await screen.findByLabelText("First name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("alertdialog", { name: ENDED });
    refuse = false;
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByText(ENDED)).not.toBeInTheDocument());
    expect(screen.getByLabelText("First name")).toHaveValue("Ada");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("The contact")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(2);
  });

  it.each([
    ["somebody else signed in", "00000000-0000-4000-8000-0000000000a9", "Continue"],
    ["the person leaves", undefined, "Leave without saving"],
  ])("clears everything and reloads when %s", async (_case, otherUser, button) => {
    const { user, endSession, signIn, backgroundRead, queryClient, closeTab } = await openPage(note);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    endSession();
    await backgroundRead();
    await screen.findByRole("alertdialog", { name: ENDED });
    if (otherUser) signIn(otherUser);
    vi.stubGlobal("location", { ...window.location, reload });
    const clear = vi.spyOn(queryClient, "clear");
    await user.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(clear).toHaveBeenCalled();
    // The browser must not ask again on the way out.
    expect(closeTab()).toBe(false);
  });

  it.each([
    ["before the page noticed the end of the session", false],
    ["while the page waits for the sign-in", true],
  ])("never goes on for somebody else who signed in %s", async (_case, noticed) => {
    const { user, endSession, signIn, backgroundRead, readMe, calls } = await openPage(note);
    await user.type(await screen.findByLabelText("Text"), "Half a note");
    endSession();
    if (noticed) {
      await backgroundRead();
      await screen.findByRole("alertdialog", { name: ENDED });
    }
    vi.stubGlobal("location", { ...window.location, reload });
    signIn("00000000-0000-4000-8000-0000000000a9");
    // The app reads the person again by itself, before the dialog does.
    await readMe();
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });
});
