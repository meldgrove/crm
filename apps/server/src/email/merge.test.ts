import { describe, expect, it } from "vitest";
import { findMergeFields, isRecipientField } from "@crm/shared/api/email-merge";
import {
  exampleMergeData,
  recipientFieldsUsed,
  registerMergeFields,
  renderEmail,
  renderMergeFields,
  renderSubject,
  validateMergeFields,
} from "./merge";

const data = {
  "contact.firstName": "Ada <b>",
  "contact.lastName": "Moreno & Co",
  "organization.name": 'The "Analytical" Society',
  "unsubscribe.url": "https://crm.example.org/public/unsubscribe?token=a&lang=en",
};

describe("merge fields", () => {
  it("finds placeholders with or without spaces, once each", () => {
    expect(
      findMergeFields("Hi {{contact.firstName}}", "{{ contact.firstName }} {{organization.name}}"),
    ).toEqual(["contact.firstName", "organization.name"]);
  });

  it("lists unknown placeholders", () => {
    expect(validateMergeFields("Hi {{contact.firstName}} {{first_name}} {{ contact.nickname }}")).toEqual([
      "first_name",
      "contact.nickname",
    ]);
    expect(validateMergeFields(["{{campaign.title}}"], ["campaign.title"])).toEqual([]);
  });

  it("escapes values in HTML and keeps them raw in text", () => {
    expect(renderMergeFields("<p>{{contact.firstName}} {{contact.lastName}}</p>", data, "html")).toBe(
      "<p>Ada &lt;b&gt; Moreno &amp; Co</p>",
    );
    expect(renderMergeFields("{{contact.firstName}} {{contact.lastName}}", data, "text")).toBe(
      "Ada <b> Moreno & Co",
    );
  });

  it("empties known fields without a value and keeps unknown placeholders", () => {
    expect(renderMergeFields("[{{contact.salutation}}] {{nope}}", data)).toBe("[] {{nope}}");
  });

  it("renders subjects on one line", () => {
    expect(
      renderSubject("Hello {{contact.firstName}}", { "contact.firstName": "Ada\r\nBcc: x@example.org" }),
    ).toBe("Hello Ada Bcc: x@example.org");
  });

  it("renders a whole email: values cannot become markup, links stay safe", () => {
    const rendered = renderEmail(
      {
        subject: "News for {{organization.name}}",
        bodyHtml:
          '<p>Dear {{contact.firstName}},</p><p><a href="{{unsubscribe.url}}">Unsubscribe</a></p><p><a href="{{contact.lastName}}">x</a></p>',
      },
      { ...data, "contact.lastName": "javascript:alert(1)" },
    );
    expect(rendered.subject).toBe('News for The "Analytical" Society');
    expect(rendered.html).toBe(
      '<p>Dear Ada &lt;b&gt;,</p><p><a href="https://crm.example.org/public/unsubscribe?token=a&amp;lang=en" target="_blank" rel="noopener noreferrer">Unsubscribe</a></p><p><a>x</a></p>',
    );
    expect(rendered.text).toContain("Dear Ada <b>,");
    expect(rendered.text).toContain(
      "Unsubscribe [https://crm.example.org/public/unsubscribe?token=a&lang=en]",
    );
  });

  it("knows which fields need a single recipient", () => {
    expect(isRecipientField("contact.firstName")).toBe(true);
    expect(isRecipientField("sender.name")).toBe(false);
    expect(recipientFieldsUsed(["{{sender.name}} {{organization.name}}"])).toEqual(["organization.name"]);
  });

  it("accepts fields registered by other modules", () => {
    registerMergeFields([
      { key: "test.title", label: { en: "Title", de: "Titel" }, example: "Summer party" },
    ]);
    expect(validateMergeFields("{{test.title}}")).toEqual([]);
    expect(exampleMergeData()["test.title"]).toBe("Summer party");
    expect(renderMergeFields("{{test.title}}", {})).toBe("");
  });
});
