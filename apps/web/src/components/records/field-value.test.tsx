import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { FieldValue } from "./field-value";
import { field, renderWithApp } from "./test-utils";

afterEach(() => cleanup());

describe("FieldValue", () => {
  it.each(["www.example.org", "www.example.org:8443/about"])(
    "links %s without a scheme to the site, not into the app",
    async (address) => {
      renderWithApp(<FieldValue field={field({ key: "website", kind: "url" })} value={address} />);
      expect(await screen.findByRole("link", { name: address })).toHaveAttribute(
        "href",
        `https://${address}`,
      );
    },
  );

  it.each(["http://example.org/a", "http:example.org/a"])("keeps the scheme of %s", async (address) => {
    renderWithApp(<FieldValue field={field({ key: "website", kind: "url" })} value={address} />);
    expect(await screen.findByRole("link")).toHaveAttribute("href", address);
  });
});
