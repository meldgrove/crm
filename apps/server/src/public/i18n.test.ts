import { describe, expect, it } from "vitest";
import {
  localeFromAcceptLanguage,
  localizedPath,
  PUBLIC_MESSAGES,
  publicT,
  resolvePublicLocale,
} from "./i18n";

describe("public catalog", () => {
  it("has every English key in German, with the same placeholders", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const [key, english] of Object.entries(PUBLIC_MESSAGES.en)) {
      const german = PUBLIC_MESSAGES.de[key as keyof typeof PUBLIC_MESSAGES.en];
      expect(german, key).toBeTruthy();
      expect(placeholders(german), key).toEqual(placeholders(english));
    }
  });

  it("interpolates parameters", () => {
    expect(publicT("en")("errorTooLong", { max: 20 })).toBe("Use at most 20 characters.");
    expect(publicT("de")("errorNumberMin", { min: 3 })).toBe("Gib eine Zahl von mindestens 3 ein.");
  });
});

describe("locale negotiation", () => {
  it("prefers ?lang=, then Accept-Language by quality, then the fallback", () => {
    expect(resolvePublicLocale({ query: "de", acceptLanguage: "en", fallback: "en" })).toBe("de");
    expect(resolvePublicLocale({ query: "fr", acceptLanguage: "de-AT,en;q=0.5", fallback: "en" })).toBe("de");
    expect(resolvePublicLocale({ query: null, acceptLanguage: "fr-FR, es", fallback: "de" })).toBe("de");
    expect(localeFromAcceptLanguage("en;q=0.4, de;q=0.9, fr")).toBe("de");
    expect(localeFromAcceptLanguage("de;q=0, en-US")).toBe("en");
    expect(localeFromAcceptLanguage("*")).toBeNull();
  });

  it("builds paths that keep the language", () => {
    expect(localizedPath("/public/forms/feedback", "de")).toBe("/public/forms/feedback?lang=de");
    expect(localizedPath("/public/forms/feedback?lang=en&x=1#top", "de")).toBe(
      "/public/forms/feedback?lang=de&x=1#top",
    );
  });
});
