import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { Form } from "@crm/shared/api/forms";
import type { Pipeline } from "@crm/shared/api/deals";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { ActivityComposer } from "@/modules/activities/components/activity-composer";
import { MeetingComposer } from "@/modules/appointments/composer";
import { ContactForm } from "@/modules/contacts/contact-form";
import { DealForm } from "@/modules/deals/deal-form";
import { ComposeEmailDialog } from "@/modules/emails/components/compose-email-dialog";
import { TemplatesPage } from "@/modules/emails/pages/templates-page";
import { BuildTab } from "@/modules/forms/components/build-tab";
import { SettingsTab } from "@/modules/forms/components/settings-tab";
import { MailingEditor } from "@/modules/mailings/mailing-editor";
import { OrganizationForm } from "@/modules/organizations/organization-form";
import { hasUnsavedChanges, sameValues } from "./unsaved";

const ID = "00000000-0000-4000-8000-0000000000c1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pipeline = {
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "Grants",
  isActive: true,
  stages: [{ id: "00000000-0000-4000-8000-0000000000b2", name: "Lead", kind: "open", color: "gray" }],
} as unknown as Pipeline;

const form: Form = {
  id: ID,
  title: "Neighbourhood survey",
  description: null,
  slug: "survey",
  status: "draft",
  locale: "en",
  contactMode: "none",
  captcha: true,
  owner: null,
  team: null,
  access: "manage",
  submissionCount: 0,
  lastSubmissionAt: null,
  publicUrl: "https://crm.example.org/public/forms/survey",
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-02T10:00:00.000Z",
  fields: [{ id: "mail", type: "email", label: "Email", description: null, required: true, options: [] }],
  removedFields: [],
  contactMapping: {},
  contactTags: [],
  successMessage: null,
};

describe("useUnsavedChanges", () => {
  it.each<[name: string, page: ReactNode, label: string | RegExp, open?: string]>([
    ["a contact", <ContactForm />, "First name"],
    ["an organization", <OrganizationForm />, /^Name/],
    ["a deal", <DealForm pipelines={[pipeline]} prefill={{ organizationId: ID }} />, /^Title/],
    ["a note", <ActivityComposer entityType="contact" entityId={ID} />, "Text"],
    ["a meeting", <MeetingComposer contactId={ID} />, "Meeting title", "Log meeting"],
    ["an email", <ComposeEmailDialog open onOpenChange={() => undefined} />, "Subject"],
    ["a template", <TemplatesPage search={{}} />, /^Name/, "New template"],
    ["a mailing", <MailingEditor step="content" onStep={() => undefined} />, /^Name/],
    ["the settings of a form", <SettingsTab form={form} canWrite />, /^Title/],
    ["a question of a form", <BuildTab form={form} canWrite />, /^Question(?!s)/, "Edit Email"],
  ])("knows about unsaved text in %s, and forgets it with the page", async (_name, page, label, open) => {
    stubApi({
      "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
      "GET /metadata/organization/fields": () => ({ entityType: "organization", fields: [], groups: [] }),
      "GET /metadata/deal/fields": () => ({ entityType: "deal", fields: [], groups: [] }),
      "GET /search/labels": () => ({ [ID]: "Garden association" }),
      "GET /emails/accounts": () => ({ items: [] }),
      "GET /email-templates": () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
      "GET /email-templates/categories": () => ({ categories: [] }),
    });
    const user = userEvent.setup();
    const { unmount } = renderWithApp(page);
    if (open) await user.click((await screen.findAllByRole("button", { name: open }))[0]!);
    const input = await screen.findByLabelText(label);
    expect(hasUnsavedChanges()).toBe(false);
    await user.type(input, "x");
    await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
    unmount();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("tells an unclear number from an empty one", () => {
    expect(sameValues({ amount: NaN }, { amount: null })).toBe(false);
    expect(sameValues({ tags: ["a"] }, { tags: ["a"] })).toBe(true);
  });
});
