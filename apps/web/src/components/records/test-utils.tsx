import type { ReactNode } from "react";
import { vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { FieldDescriptor } from "@crm/shared/api/records";
import type { Me } from "@crm/shared/api/me";
import type { Role } from "@crm/shared/roles";
import { TooltipProvider } from "@meldgrove/ui/tooltip";
import { LocaleContext } from "@/i18n";

/** Test support for the record components and the modules built on them. */

// jsdom lacks what Radix (popovers, selects) measures and captures.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
if (typeof Element !== "undefined") {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
}
if (typeof window !== "undefined") window.scrollTo = () => undefined;

export function testMe(role: Role = "member"): Me {
  return {
    user: {
      id: "00000000-0000-4000-8000-0000000000a1",
      name: "Robin Example",
      email: "robin@example.org",
      role,
      image: null,
      twoFactorEnabled: false,
    },
    teams: [],
    preferences: {
      locale: "en",
      timeZone: "UTC",
      dateFormat: "iso",
      numberFormat: "1,234.56",
      theme: "light",
    },
    organization: {
      name: "Example Garden Club",
      defaultCurrency: "EUR",
      defaultTimeZone: "UTC",
      defaultLocale: "en",
      brandColor: "#2563eb",
      logoUrl: "",
    },
    security: { hasPassword: true, hasSso: false, twoFactorRequired: false },
  } as Me;
}

/** Renders inside a memory router and a query client that knows the signed-in person. */
export function renderWithApp(
  ui: ReactNode,
  options: { role?: Role; preferences?: Partial<Me["preferences"]> } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const me = testMe(options.role);
  queryClient.setQueryData(["me"], { ...me, preferences: { ...me.preferences, ...options.preferences } });
  const root = createRootRoute({ component: () => <>{ui}</> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ["/"] }) });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <LocaleContext.Provider value="en">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </LocaleContext.Provider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

export type ApiCall = { method: string; path: string; url: URL; body: unknown };

/**
 * Replaces `fetch`: `routes["METHOD /path"]` (path below /api/v1) returns a
 * JSON body, a Response, or throws. Returns the calls made.
 */
export function stubApi(routes: Record<string, (call: ApiCall) => unknown>): ApiCall[] {
  const calls: ApiCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, "http://localhost:3000");
      const method = init.method ?? "GET";
      const path = url.pathname.replace(/^\/api\/v1/, "");
      const call = {
        method,
        path,
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const route = routes[`${method} ${path}`];
      if (!route) {
        return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), {
          status: 404,
        });
      }
      const result = await route(call);
      return result instanceof Response
        ? result
        : new Response(JSON.stringify(result ?? null), { status: 200 });
    }),
  );
  return calls;
}

/** Leaves a date field as browsers do while a part of the date is missing (jsdom has no such state). */
export function unfinishedDate(input: HTMLElement, unfinished = true) {
  Object.defineProperty(input, "validity", { configurable: true, value: { badInput: unfinished } });
  if (unfinished) fireEvent.change(input, { target: { value: "" } });
  fireEvent.keyUp(input, { key: "Backspace" });
}

/** A field descriptor with sensible defaults. */
export function field(
  overrides: Partial<FieldDescriptor> & Pick<FieldDescriptor, "key" | "kind">,
): FieldDescriptor {
  return {
    label: overrides.key,
    source: overrides.key.startsWith("custom.") ? "custom" : "core",
    filterable: true,
    sortable: true,
    editable: true,
    writable: true,
    required: false,
    defaultVisible: false,
    ...overrides,
  };
}
