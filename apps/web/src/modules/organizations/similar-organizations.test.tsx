import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { SimilarOrganizations } from "./similar-organizations";

const ACME = "00000000-0000-4000-8000-0000000000a1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SimilarOrganizations", () => {
  it("warns about organizations with a similar name or the same domain", async () => {
    const calls = stubApi({
      "GET /organizations/similar": () => ({
        items: [
          {
            id: ACME,
            name: "Acme Foundation",
            type: "Foundation",
            website: "https://acme.example.org",
            addressCity: "Springfield",
            reasons: ["similar_name", "same_domain"],
          },
        ],
      }),
    });
    renderWithApp(<SimilarOrganizations name="Acme" website="acme.example.org" email="" />);

    const warning = await screen.findByRole("status", { name: "Possible duplicates" }, { timeout: 2000 });
    const link = within(warning).getByRole("link", { name: "Acme Foundation" });
    expect(link).toHaveAttribute("href", `/organizations/${ACME}`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(within(warning).getByText("Foundation · Springfield")).toBeInTheDocument();
    expect(within(warning).getByText("Similar name")).toBeInTheDocument();
    expect(within(warning).getByText("Same domain")).toBeInTheDocument();
    const query = calls.find((call) => call.path === "/organizations/similar")!.url.searchParams;
    expect(query.get("name")).toBe("Acme");
    expect(query.get("website")).toBe("acme.example.org");
    expect(query.has("email")).toBe(false);
  });

  it("stays quiet for short input and when nothing matches", async () => {
    const user = userEvent.setup();
    const calls = stubApi({ "GET /organizations/similar": () => ({ items: [] }) });
    function Harness() {
      const [name, setName] = useState("");
      return (
        <>
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <SimilarOrganizations name={name} website="" email="" />
        </>
      );
    }
    renderWithApp(<Harness />);
    await user.type(await screen.findByLabelText("Name"), "Ac");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(calls).toHaveLength(0);
    await user.type(screen.getByLabelText("Name"), "me");
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 2000 });
    expect(calls[0]!.url.searchParams.get("name")).toBe("Acme");
    expect(screen.queryByRole("status", { name: "Possible duplicates" })).not.toBeInTheDocument();
  });
});
