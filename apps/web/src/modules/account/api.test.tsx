import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Me } from "@crm/shared/api/me";
import { meQuery } from "@/hooks/use-me";
import { stubApi, testMe } from "@/components/records/test-utils";
import { useSavedTheme, useUpdateMe } from "./api";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(meQuery.queryKey, testMe());
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => ({ theme: useSavedTheme(), update: useUpdateMe() }), { wrapper });
  const theme = () => client.getQueryData<Me>(meQuery.queryKey)!.preferences.theme;
  return { client, hook, theme };
}

describe("useSavedTheme", () => {
  it("saves quick choices one after the other and keeps the last", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    const sent: string[] = [];
    stubApi({
      "PATCH /me": async (call) => {
        const theme = (call.body as { preferences: { theme: string } }).preferences.theme;
        sent.push(theme);
        if (theme === "dark") await first;
        // The server answers with what it has; the page keeps what the person chose last.
        return testMe();
      },
    });
    const { hook, theme } = setup();
    act(() => hook.result.current.theme[1]("dark"));
    act(() => hook.result.current.theme[1]("system"));
    await waitFor(() => expect(theme()).toBe("system"));
    expect(sent).toEqual(["dark"]);
    act(() => release());
    await waitFor(() => expect(sent).toEqual(["dark", "system"]));
    await waitFor(() => expect(hook.result.current.theme[0]).toBe("system"));
  });
});

describe("useUpdateMe", () => {
  it("keeps the appearance shown when it saves something else", async () => {
    stubApi({ "PATCH /me": () => ({ ...testMe(), user: { ...testMe().user, name: "Robin New" } }) });
    const { client, hook, theme } = setup();
    client.setQueryData<Me>(
      meQuery.queryKey,
      (me) => me && { ...me, preferences: { ...me.preferences, theme: "dark" } },
    );
    await act(() => hook.result.current.update.mutateAsync({ name: "Robin New" }));
    expect(client.getQueryData<Me>(meQuery.queryKey)!.user.name).toBe("Robin New");
    expect(theme()).toBe("dark");
  });
});
