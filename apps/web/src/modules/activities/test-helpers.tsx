import type { ReactNode } from "react";
import { vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Me } from "@crm/shared/api/me";
import { LocaleContext } from "@/i18n";

/** Test support for components of the activities and notifications modules. */

export const testMe = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Ada Example",
    email: "ada@example.org",
    role: "member",
    image: null,
    twoFactorEnabled: false,
  },
  teams: [],
  preferences: {
    locale: "en",
    timeZone: "UTC",
    dateFormat: "iso",
    numberFormat: "1,234.56",
    theme: "system",
  },
  organization: {
    name: "Example Association",
    defaultCurrency: "EUR",
    defaultTimeZone: "UTC",
    defaultLocale: "en",
    brandColor: "#2563eb",
    logoUrl: "",
  },
} as unknown as Me;

// Radix measures elements with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/** Renders inside a router, a query client with the signed-in person, and the English locale. */
export function renderInApp(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["me"], testMe);
  const rootRoute = createRootRoute({ component: () => <>{ui}</> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <LocaleContext.Provider value="en">
        <RouterProvider router={router} />
      </LocaleContext.Provider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

export type FetchCall = { method: string; url: URL; body: unknown };
type Handler = (call: FetchCall) => unknown;

/**
 * Replaces `fetch` with handlers keyed by "METHOD /path" (under /api/v1).
 * Returns the list of calls made.
 */
export function mockApi(handlers: Record<string, Handler>): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, "http://localhost:3000");
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      const call = { method, url, body };
      calls.push(call);
      const handler = handlers[`${method} ${url.pathname.replace(/^\/api\/v1/, "")}`];
      if (!handler) {
        return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), {
          status: 404,
        });
      }
      const result = await handler(call);
      return result instanceof Response ? result : new Response(JSON.stringify(result), { status: 200 });
    }),
  );
  return calls;
}
