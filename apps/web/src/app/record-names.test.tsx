import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { contactQuery } from "@/modules/contacts/api";
import { adminKeys } from "@/modules/admin/api";
import { emailKeys } from "@/modules/emails/api";
import { nameOf, useRecordName } from "./record-names";

const ID = "66666666-6666-4666-8666-666666666666";

function setup(record: { itemHref: string; id: string } | null) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useRecordName(record, "(no subject)"), { wrapper });
  return { client, hook };
}

describe("useRecordName", () => {
  it("names the record once its page has loaded it, without fetching it", () => {
    const { client, hook } = setup({ itemHref: "/contacts", id: ID });
    expect(hook.result.current).toBeUndefined();
    act(() => client.setQueryData(contactQuery(ID).queryKey, { id: ID, name: "Ada Example" } as never));
    expect(hook.result.current).toBe("Ada Example");
    expect(client.getQueryCache().findAll()).toHaveLength(1);
  });

  it("finds an email whichever way its page loaded it, and a team", () => {
    const email = setup({ itemHref: "/emails", id: ID });
    act(() => email.client.setQueryData(emailKeys.detail(ID, true), { id: ID, subject: "Hello" }));
    expect(email.hook.result.current).toBe("Hello");

    const team = setup({ itemHref: "/admin/teams", id: ID });
    act(() => team.client.setQueryData(adminKeys.team(ID), { id: ID, name: "Volunteers" }));
    expect(team.hook.result.current).toBe("Volunteers");
  });

  it("names an email without a subject", () => {
    const { client, hook } = setup({ itemHref: "/emails", id: ID });
    act(() => client.setQueryData(emailKeys.detail(ID, false), { id: ID, subject: null }));
    expect(hook.result.current).toBe("(no subject)");
  });

  it("has no name without a record", () => {
    expect(setup(null).hook.result.current).toBeUndefined();
    expect(setup({ itemHref: "/", id: ID }).hook.result.current).toBeUndefined();
  });
});

describe("nameOf", () => {
  it("takes the name, else the title, else the subject", () => {
    expect(nameOf({ name: "Meadow Trust", title: "x" })).toBe("Meadow Trust");
    expect(nameOf({ title: "Roof repair" })).toBe("Roof repair");
    expect(nameOf({ name: " ", subject: null, title: "Harvest supper" })).toBe("Harvest supper");
    expect(nameOf({ subject: null })).toBeUndefined();
    expect(nameOf(undefined)).toBeUndefined();
  });
});
