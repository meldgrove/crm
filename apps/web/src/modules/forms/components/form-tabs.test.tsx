import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Form, FormSubmission } from "@crm/shared/api/forms";
import { field, renderWithApp, stubApi } from "@/components/records/test-utils";
import { BuildTab } from "./build-tab";
import { SettingsTab } from "./settings-tab";
import { ShareTab } from "./share-tab";
import { SubmissionsTab } from "./submissions-tab";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FORM_ID = "00000000-0000-4000-8000-0000000000f1";
const CONTACT_ID = "00000000-0000-4000-8000-0000000000c1";

const FORM: Form = {
  id: FORM_ID,
  title: "Neighbourhood survey",
  description: "Tell us what you need.",
  slug: "survey",
  status: "published",
  locale: "en",
  contactMode: "contact",
  captcha: true,
  owner: { id: "00000000-0000-4000-8000-0000000000a1", label: "Robin Example" },
  team: null,
  access: "manage",
  submissionCount: 2,
  lastSubmissionAt: "2026-11-01T10:00:00.000Z",
  publicUrl: "https://crm.example.org/public/forms/survey",
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-02T10:00:00.000Z",
  fields: [
    { id: "mail", type: "email", label: "Email", description: null, required: true, options: [] },
    {
      id: "topic",
      type: "single_choice",
      label: "Topic",
      description: null,
      required: false,
      options: [
        { value: "garden", label: "Community garden", removed: false },
        { value: "repair", label: "Repair café", removed: false },
      ],
    },
  ],
  removedFields: [
    { id: "age", type: "number", label: "Age", description: null, required: false, options: [] },
  ],
  contactMapping: { mail: "email" },
  contactTags: [],
  successMessage: null,
};

const SUBMISSIONS: FormSubmission[] = [
  {
    id: "00000000-0000-4000-8000-0000000000b1",
    formId: FORM_ID,
    answers: { mail: "ada@example.org", topic: "repair", age: 41 },
    contactOutcome: "matched",
    contact: { id: CONTACT_ID, label: "Ada Example" },
    locale: "de",
    createdAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-0000000000b2",
    formId: FORM_ID,
    answers: { topic: "garden" },
    contactOutcome: null,
    contact: null,
    locale: "en",
    createdAt: "2026-10-30T10:00:00.000Z",
  },
];

const CATALOG = {
  entityType: "contact",
  groups: [],
  fields: [field({ key: "email", kind: "email", label: "Email" })],
};

describe("form tabs", () => {
  it("saves edited questions and shows the server's problems on the question", async () => {
    let attempt = 0;
    const calls = stubApi({
      "GET /metadata/contact/fields": () => CATALOG,
      [`PATCH /forms/${FORM_ID}`]: (call) => {
        attempt++;
        if (attempt === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: "validation_error",
                message: "Check the highlighted fields",
                fields: { "fields.0.type": ["People answered this question, so its type can't change."] },
              },
            }),
            { status: 422 },
          );
        }
        const body = call.body as { fields: Form["fields"] };
        return { ...FORM, fields: body.fields.map((item) => ({ ...item, options: [] })) };
      },
    });
    const user = userEvent.setup();
    renderWithApp(<BuildTab form={FORM} canWrite />);
    expect(await screen.findByText("Fills Email")).toBeInTheDocument();
    expect(screen.getByText(/This form is live/)).toBeInTheDocument();
    expect(
      screen.getByText("1 removed questions keep their answers in submissions and exports."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove Topic" }));
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    await user.click(within(bar).getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("People answered this question, so its type can't change."),
    ).toBeInTheDocument();
    const email = within(screen.getByRole("list", { name: "Questions" })).getAllByRole("listitem")[0]!;
    expect(email).toHaveTextContent("its type can't change");

    await user.click(within(bar).getByRole("button", { name: "Save changes" }));
    await vi.waitFor(() =>
      expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument(),
    );
    const patches = calls.filter((call) => call.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[1]!.body).toEqual({
      fields: [{ id: "mail", type: "email", label: "Email", description: null, required: true }],
    });
  });

  it("changes settings and sends only what changed", async () => {
    const calls = stubApi({
      "GET /metadata/contact/fields": () => CATALOG,
      [`PATCH /forms/${FORM_ID}`]: (call) => ({ ...FORM, ...(call.body as object) }),
    });
    const user = userEvent.setup();
    renderWithApp(<SettingsTab form={FORM} canWrite />);
    const title = await screen.findByRole("textbox", { name: "Title" });
    const slug = screen.getByRole("textbox", { name: "Address" });
    await user.clear(slug);
    await user.type(slug, "Bad Slug");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Use lowercase letters, digits and single hyphens")).toBeInTheDocument();
    expect(slug).toHaveFocus();
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);

    await user.clear(slug);
    await user.type(slug, "spring-survey");
    await user.clear(title);
    await user.type(title, "Spring survey");
    await user.click(screen.getByRole("switch", { name: "Security check" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1));
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({
      title: "Spring survey",
      slug: "spring-survey",
      captcha: false,
    });
    expect(await screen.findByRole("combobox", { name: "Contact field for Email" })).toHaveTextContent(
      "Email",
    );
  });

  it("lists submissions with their contact outcome and opens one", async () => {
    stubApi({
      [`GET /forms/${FORM_ID}/submissions`]: () => ({ items: SUBMISSIONS, total: 2, page: 1, pageSize: 25 }),
      [`GET /submissions/${SUBMISSIONS[0]!.id}`]: () => ({
        ...SUBMISSIONS[0],
        form: { id: FORM_ID, label: FORM.title },
        fields: [
          ...FORM.fields.map((item) => ({ ...item, removed: false })),
          { ...FORM.removedFields[0]!, removed: true },
        ],
      }),
    });
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const view = renderWithApp(<SubmissionsTab form={FORM} selected={undefined} onSelect={onSelect} />);
    expect(await screen.findByText("Unverified match")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ada Example" })).toHaveAttribute(
      "href",
      `/contacts/${CONTACT_ID}`,
    );
    expect(screen.getByText("No contact")).toBeInTheDocument();
    expect(screen.getByText("ada@example.org · Repair café · 41")).toBeInTheDocument();
    expect(screen.getByText("2 submissions")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /^Open submission from/ })[0]!);
    expect(onSelect).toHaveBeenCalledWith(SUBMISSIONS[0]!.id);
    view.unmount();

    renderWithApp(<SubmissionsTab form={FORM} selected={SUBMISSIONS[0]!.id} onSelect={onSelect} />);
    const sheet = await screen.findByRole("dialog", { name: "Submission" });
    expect(await within(sheet).findByText("Age (removed question)")).toBeInTheDocument();
    expect(within(sheet).getByText("Repair café")).toBeInTheDocument();
    expect(within(sheet).getByText(/anyone can type a known address/)).toBeInTheDocument();
    expect(within(sheet).getByText("Language: German")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Delete submission" })).toBeInTheDocument();
  });

  it("shows the public link and the embed code", async () => {
    stubApi({});
    renderWithApp(<ShareTab form={{ ...FORM, status: "draft" }} />);
    expect(await screen.findByDisplayValue(FORM.publicUrl)).toBeInTheDocument();
    expect(screen.getByText(/Publish the form to open this link/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Embed code" })).toHaveValue(
      '<iframe src="https://crm.example.org/public/forms/survey?embed=1" title="Neighbourhood survey" width="100%" height="760" style="border:0;max-width:760px" loading="lazy"></iframe>',
    );
    expect(screen.getByRole("button", { name: "Manage access" })).toBeInTheDocument();
  });
});
