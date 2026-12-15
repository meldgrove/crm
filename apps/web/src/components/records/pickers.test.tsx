import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Ref } from "@/lib/records";
import { RecordPicker, UserPicker } from "./pickers";
import { renderWithApp, stubApi } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const names = ["Anna Abel", "Ben Busch", "Maria Meyer"];
const matching = (url: URL) =>
  names
    .map((label, index) => ({ id: `00000000-0000-4000-8000-00000000000${index}`, label }))
    .filter(({ label }) => label.toLowerCase().includes((url.searchParams.get("q") ?? "").toLowerCase()));

function setup(initial: Ref | null, kind: "owner" | "contact" = "owner") {
  stubApi({
    "GET /sharing/principals": ({ url }) => ({
      items: matching(url).map((item) => ({ ...item, principalType: "user", detail: null })),
    }),
    "GET /search": ({ url }) => ({
      results: matching(url).map(({ id, label }) => ({ id, title: label, subtitle: null, type: "contact" })),
    }),
  });
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    const props = {
      "aria-label": "Person",
      value,
      noneLabel: "Nobody",
      onChange: (next: Ref | null) => {
        onChange(next?.label ?? null);
        setValue(next);
      },
    };
    return kind === "owner" ? <UserPicker {...props} /> : <RecordPicker entityType="contact" {...props} />;
  }
  renderWithApp(<Host />);
  return onChange;
}

describe("pickers", () => {
  it("chooses only a result of the text now typed", async () => {
    const onChange = setup(null);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Person" }));
    await screen.findByRole("option", { name: "Anna Abel" });

    await user.keyboard("Maria{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("option", { name: "Anna Abel" })).not.toBeInTheDocument();

    await screen.findByRole("option", { name: "Maria Meyer" });
    await user.keyboard("{Enter}");
    expect(onChange.mock.calls).toEqual([["Maria Meyer"]]);
  });

  it("does not offer records of an earlier text while the next search runs", async () => {
    const onChange = setup(null, "contact");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Person" }));
    await user.keyboard("an");
    await screen.findByRole("option", { name: "Anna Abel" });
    await user.keyboard("{Backspace}{Backspace}mar{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    await screen.findByRole("option", { name: "Maria Meyer" });
    await user.keyboard("{Enter}");
    expect(onChange.mock.calls).toEqual([["Maria Meyer"]]);
  });

  it("clears the choice only on purpose, not with Enter after a name", async () => {
    const onChange = setup({ id: "00000000-0000-4000-8000-000000000001", label: "Ben Busch" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Person" }));
    expect(await screen.findByRole("option", { name: "Nobody" })).toBeInTheDocument();
    await user.keyboard("Maria");
    await screen.findByRole("option", { name: "Maria Meyer" });
    await waitFor(() => expect(screen.queryByRole("option", { name: "Ben Busch" })).not.toBeInTheDocument());
    await user.keyboard("{Enter}");
    expect(onChange.mock.calls).toEqual([["Maria Meyer"]]);
  });
});
