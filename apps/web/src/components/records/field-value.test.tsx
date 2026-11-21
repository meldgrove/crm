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

  it("keeps a web address with a scheme", async () => {
    renderWithApp(<FieldValue field={field({ key: "website", kind: "url" })} value="http://example.org/a" />);
    expect(await screen.findByRole("link", { name: "example.org/a" })).toHaveAttribute(
      "href",
      "http://example.org/a",
    );
  });
});
