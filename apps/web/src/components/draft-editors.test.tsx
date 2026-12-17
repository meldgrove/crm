import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { RecordTimeline } from "@/modules/activities/components/record-timeline";
import { SettingsPage } from "@/modules/admin/pages/settings-page";
import { EmailAccountsPage } from "@/modules/emails/pages/email-accounts-page";
import { TemplatesPage } from "@/modules/emails/pages/templates-page";
import { RecordFollowUp } from "@/modules/follow-ups/record-follow-up";
import { useForm } from "@/modules/forms/api";
import { BuildTab } from "@/modules/forms/components/build-tab";
import { SettingsTab } from "@/modules/forms/components/settings-tab";
import { SegmentPage } from "@/modules/segments/segment-page";

/** Every editor keeps what was typed when somebody else saves meanwhile: see `draft.tsx`. */

const ID = "00000000-0000-4000-8000-0000000000c1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const form = (description: string) => ({
  id: ID,
  title: "Neighbourhood survey",
  description,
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
  fields: [
    { id: "mail", type: "email", label: description, description: null, required: true, options: [] },
    {
      id: "topic",
      type: "single_choice",
      label: "Topic",
      description: null,
      required: false,
      options: [{ value: "garden", label: "Garden", removed: false }],
    },
  ],
  removedFields: [],
  contactMapping: {},
  contactTags: [],
  successMessage: null,
});

function FormEditor({ children }: { children: (form: never) => ReactNode }) {
  const query = useForm(ID);
  return query.data ? children(query.data as never) : null;
}

type Editor = {
  page: ReactNode;
  /** The address the editor reads, and what it answers while the saved text is `text`. */
  read: [path: string, answer: (text: string) => unknown];
  label: string | RegExp;
  /** Buttons to click until the text can be typed. */
  open?: (string | RegExp)[];
  role?: "admin" | "superadmin";
};

const editors: Record<string, Editor> = {
  "a segment": {
    page: <SegmentPage id={ID} search={{}} />,
    read: [
      `/segments/${ID}`,
      (text) => ({ id: ID, name: "Volunteers", description: text, type: "static", filters: null, access: "manage", team: null, owner: null, memberCount: 0 }), // prettier-ignore
    ],
    open: ["Edit"],
    label: "Description",
  },
  "the conditions of a segment": {
    page: <SegmentPage id={ID} search={{}} />,
    read: [
      `/segments/${ID}`,
      (text) => ({
        id: ID,
        name: "Volunteers",
        description: null,
        type: "dynamic",
        filters: {
          connector: "and",
          groups: [{ connector: "and", rules: [{ field: "addressCity", operator: "equals", value: text }] }],
        },
        access: "manage",
        team: null,
        owner: null,
        memberCount: 0,
      }),
    ],
    label: "Value",
  },
  "the organization's settings": {
    page: <SettingsPage />,
    read: [
      "/settings",
      (text) => ({
        values: {
          organizationName: text,
          defaultCurrency: "EUR",
          defaultTimeZone: "UTC",
          defaultLocale: "en",
          emailSignatureHtml: "",
          brandColor: "#2563eb",
          logoUrl: "",
          privacyPolicyUrl: "",
        },
      }),
    ],
    label: "Organization name",
    role: "admin",
  },
  "the settings of a form": {
    page: <FormEditor>{(data) => <SettingsTab form={data} canWrite />}</FormEditor>,
    read: [`/forms/${ID}`, form],
    label: "Description",
  },
  "a question of a form": {
    page: <FormEditor>{(data) => <BuildTab form={data} canWrite />}</FormEditor>,
    read: [`/forms/${ID}`, form],
    open: [/^Edit Saved/],
    label: /^Question(?!s)/,
  },
  "an email template": {
    page: <TemplatesPage search={{}} />,
    read: [
      "/email-templates",
      (text) => ({
        items: [
          { id: ID, name: "Opening hours", category: null, team: null, subject: text, bodyHtml: "<p>Hello</p>", access: "manage", updatedAt: "2026-11-01T10:00:00.000Z" }, // prettier-ignore
        ],
        total: 1,
        page: 1,
        pageSize: 50,
      }),
    ],
    open: ["Opening hours"],
    label: "Subject",
  },
  "an email account": {
    page: <EmailAccountsPage search={{}} />,
    read: [
      "/email-accounts",
      (text) => ({
        items: [
          { id: ID, name: "Office", team: null, isDefault: true, isActive: true, fromName: text, fromEmail: "office@example.org", replyTo: null, smtpHost: "smtp.example.org", smtpPort: 587, smtpSecurity: "starttls", smtpUser: null, hasSmtpPassword: false, sendRatePerMinute: 120, imapEnabled: false, imapHost: null, imapPort: 993, imapSecurity: "tls", imapUser: null, hasImapPassword: false, imapMailbox: "INBOX", trustedAuthservId: null, hasInboundSecret: false, inboundUrl: "http://localhost/x", eventsUrl: "http://localhost/y", createdAt: "2026-11-01T10:00:00.000Z", updatedAt: "2026-11-01T10:00:00.000Z" }, // prettier-ignore
        ],
      }),
    ],
    open: ["Actions", "Edit"],
    label: "Sender name",
    role: "superadmin",
  },
  "a follow-up": {
    page: <RecordFollowUp entityType="deal" entityId={ID} canWrite owner="Alex" />,
    read: [
      `/follow-ups/deal/${ID}`,
      (text) => ({ followUp: { action: text, dueDate: "2027-03-28", remind: false, revision: text } }),
    ],
    open: ["Edit or reschedule"],
    label: "Next action",
  },
  "a timeline entry": {
    page: <RecordTimeline entityType="contact" entityId={ID} canWrite={false} />,
    read: [
      "/activities",
      (text) => ({
        items: [
          { id: ID, entityType: "contact", entityId: ID, type: "note", title: "Call", body: text, occurredAt: "2026-11-01T10:00:00.000Z", metadata: {}, related: null, actor: { kind: "user", id: ID, label: "Robin Example" }, canEdit: true, entityLabel: null, createdAt: "2026-11-01T10:00:00.000Z" }, // prettier-ignore
        ],
        nextCursor: null,
      }),
    ],
    open: ["Edit entry"],
    label: "Text",
  },
};

describe.each(Object.entries(editors))("%s", (_name, editor) => {
  async function setup() {
    let saved = "Saved text";
    const [path, answer] = editor.read;
    const calls = stubApi({
      "GET /metadata/contact/fields": () => ({
        entityType: "contact",
        fields: [
          { key: "addressCity", kind: "text", label: "City", source: "core", operators: ["equals"], filterable: true, sortable: true, writable: true, options: null }, // prettier-ignore
        ],
        groups: [],
      }),
      "GET /email-templates/categories": () => ({ categories: [] }),
      "GET /privacy/totals": () => ({ items: [] }),
      "GET /teams": () => ({ items: [] }),
      "GET /system-email": () => ({ configured: false }),
      [`GET /segments/${ID}/members`]: () => ({ items: [], total: 0, page: 1, pageSize: 50 }),
      [`GET /segments/${ID}/usage`]: () => ({ mailings: [], hidden: 0 }),
      "POST /segments/preview": () => ({ count: 0, sample: [] }),
      [`GET ${path}`]: () => answer(saved),
    });
    const user = userEvent.setup();
    const { queryClient } = renderWithApp(editor.page, { role: editor.role ?? "member" });
    for (const name of editor.open ?? []) {
      const control = await waitFor(
        () => screen.queryAllByRole("button", { name })[0] ?? screen.getAllByRole("menuitem", { name })[0]!,
      );
      await user.click(control);
    }
    const input = () => screen.findByLabelText(editor.label);
    expect(await input()).toHaveValue("Saved text");
    return {
      user,
      input,
      calls,
      /** Somebody else saves, and the page reads it. */
      changeElsewhere: async () => {
        saved = "Their text";
        await act(() => queryClient.refetchQueries({ type: "active" }));
      },
    };
  }

  it("keeps the text typed here when it changes elsewhere, and loads the newer version on request", async () => {
    const { user, input, changeElsewhere } = await setup();
    await user.type(await input(), ", and mine");
    await changeElsewhere();
    expect(await screen.findByText(/Someone else changed this/)).toBeInTheDocument();
    expect(await input()).toHaveValue("Saved text, and mine");
    for (const button of screen.queryAllByRole("button", { name: /^Save( changes| conditions)?$/ }))
      expect(button).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(async () => expect(await input()).toHaveValue("Their text"));
    expect(screen.queryByText(/Someone else changed this/)).not.toBeInTheDocument();
  });

  it("shows the newer version by itself when nothing was typed", async () => {
    const { input, changeElsewhere } = await setup();
    await changeElsewhere();
    await waitFor(async () => expect(await input()).toHaveValue("Their text"));
    expect(screen.queryByText(/Someone else changed this/)).not.toBeInTheDocument();
  });
});
