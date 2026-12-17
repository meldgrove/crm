import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FormContactMode, FormField } from "@crm/shared/api/forms";
import { field, renderWithApp, stubApi } from "@/components/records/test-utils";
import { MappingEditor } from "./mapping-editor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const question = (id: string, type: FormField["type"], label: string, required = false) => ({
  id,
  type,
  label,
  required,
});

const FIELDS = [
  question("mail", "email", "Your email", true),
  question("given", "short_text", "First name"),
  question("note", "long_text", "Anything else?"),
  question("size", "number", "People at home"),
  question("topic", "single_choice", "Topic"),
];

const CATALOG = [
  field({ key: "email", kind: "email", label: "Email" }),
  field({ key: "custom.household", kind: "number", label: "Household size" }),
  field({ key: "custom.remarks", kind: "textarea", label: "Remarks" }),
  field({ key: "custom.old", kind: "number", label: "Old count", archived: true }),
  field({ key: "custom.region", kind: "select", label: "Region" }),
  field({ key: "custom.giftAid", kind: "date", label: "Gift aid since", writable: false }),
];

function Mapping(props: {
  initial: Record<string, string>;
  fields?: typeof FIELDS;
  mode?: FormContactMode;
  serverErrors?: Record<string, string[]>;
  onChange?: (mapping: Record<string, string>) => void;
}) {
  const [mapping, setMapping] = useState(props.initial);
  return (
    <MappingEditor
      contactMode={props.mode ?? "contact"}
      fields={props.fields ?? FIELDS}
      mapping={mapping}
      catalog={CATALOG}
      serverErrors={props.serverErrors}
      onChange={(next) => {
        setMapping(next);
        props.onChange?.(next);
      }}
    />
  );
}

async function optionsOf(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox", { name }));
  const listbox = await screen.findByRole("listbox");
  const options = within(listbox)
    .getAllByRole("option")
    .map((option) => ({
      label: option.textContent,
      disabled: option.getAttribute("aria-disabled") === "true",
    }));
  await user.keyboard("{Escape}");
  return options;
}

describe("MappingEditor", () => {
  it("asks for the email question and offers only compatible contact fields", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithApp(<Mapping initial={{}} onChange={onChange} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose the question that fills the contact's email",
    );
    expect(await optionsOf(user, "Contact field for Your email")).toEqual([
      { label: "Not used", disabled: false },
      { label: "Email", disabled: false },
    ]);
    expect((await optionsOf(user, "Contact field for First name")).map((option) => option.label)).toEqual([
      "Not used",
      "First name",
      "Last name",
      "Phone",
      "Job title",
      "Remarks",
    ]);
    // Archived and select custom fields are never offered.
    expect((await optionsOf(user, "Contact field for People at home")).map((option) => option.label)).toEqual(
      ["Not used", "Household size"],
    );
    // Choice questions can't fill anything.
    expect(screen.queryByRole("combobox", { name: "Contact field for Topic" })).not.toBeInTheDocument();
    expect(screen.getByText("Can't fill a contact field")).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Contact field for Your email" }));
    await user.click(await screen.findByRole("option", { name: "Email" }));
    expect(onChange).toHaveBeenLastCalledWith({ mail: "email" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Contact field for First name" }));
    await user.click(await screen.findByRole("option", { name: "First name" }));
    expect(onChange).toHaveBeenLastCalledWith({ mail: "email", given: "firstName" });
    await user.click(screen.getByRole("combobox", { name: "Contact field for First name" }));
    await user.click(await screen.findByRole("option", { name: "Not used" }));
    expect(onChange).toHaveBeenLastCalledWith({ mail: "email" });
  });

  it("offers a field the person may not change only where it is already connected", async () => {
    stubApi({});
    const user = userEvent.setup();
    const fields = [
      question("mail", "email", "Your email", true),
      question("since", "date", "Donor since"),
      question("until", "date", "Donor until"),
    ];
    const option = (disabled: boolean) => ({ label: "Gift aid since", disabled });
    renderWithApp(<Mapping initial={{ mail: "email" }} fields={fields} />);
    await screen.findByText("Donor since");
    expect(await optionsOf(user, "Contact field for Donor since")).toContainEqual(option(true));
    cleanup();
    renderWithApp(<Mapping initial={{ mail: "email", since: "custom.giftAid" }} fields={fields} />);
    await screen.findByText("Donor since");
    expect(await optionsOf(user, "Contact field for Donor since")).toContainEqual(option(false));
  });

  it("marks fields another question fills and explains problems with a saved mapping", async () => {
    stubApi({});
    const user = userEvent.setup();
    const optional = FIELDS.map((item) => (item.id === "mail" ? { ...item, required: false } : item));
    renderWithApp(
      <Mapping
        initial={{ mail: "email", note: "custom.remarks", given: "custom.remarks" }}
        fields={[...optional, question("work", "email", "Work email")]}
        serverErrors={{ "contactMapping.size": ["Choose a contact field"] }}
      />,
    );
    expect(
      await screen.findByText("The question that fills the contact's email must be required"),
    ).toBeInTheDocument();
    const given = screen.getByRole("combobox", { name: "Contact field for First name" });
    expect(given).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(given.getAttribute("aria-describedby")!)).toHaveTextContent(
      "Another question already fills that contact field",
    );
    expect(screen.getByRole("combobox", { name: "Contact field for People at home" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(await optionsOf(user, "Contact field for Anything else?")).toContainEqual({
      label: "Remarks",
      disabled: false,
    });
    expect(await optionsOf(user, "Contact field for Work email")).toEqual([
      { label: "Not used", disabled: false },
      { label: "Email (used by another question)", disabled: true },
    ]);
  });

  it("only checks compatibility when answers don't create contacts", async () => {
    stubApi({});
    renderWithApp(<Mapping initial={{}} mode="none" />);
    expect(await screen.findByRole("combobox", { name: "Contact field for Your email" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
