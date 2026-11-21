import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { FieldValue } from "./field-value";
import { field, renderWithApp } from "./test-utils";

afterEach(() => cleanup());

describe("FieldValue", () => {
  it("links a web address without a scheme to the site, not into the app", async () => {
    renderWithApp(<FieldValue field={field({ key: "website", kind: "url" })} value="www.example.org" />);
    expect(await screen.findByRole("link", { name: "www.example.org" })).toHaveAttribute(
      "href",
      "https://www.example.org",
    );
  });

  it("keeps a web address with a scheme", async () => {
    renderWithApp(<FieldValue field={field({ key: "website", kind: "url" })} value="http://example.org/a" />);
    expect(await screen.findByRole("link", { name: "example.org/a" })).toHaveAttribute(
      "href",
      "http://example.org/a",
    );
  });
});
