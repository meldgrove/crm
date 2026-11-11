import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { translate } from "@/i18n";
import { messages } from "../messages";
import { newOption, toInputs, type DraftField } from "../lib";
import { FieldEditor } from "./field-editor";
import { FormPreview } from "./form-preview";

const t = translate(messages, "en");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const START: DraftField[] = [
  { id: "email", type: "email", label: "Email", description: "", required: true, options: [] },
  {
    id: "topic",
    type: "single_choice",
    label: "Topic",
    description: "Pick one",
    required: false,
    options: [newOption("Garden", "garden"), newOption("Repair", "repair")],
  },
];

function Editor(props: {
  onChange: (fields: DraftField[]) => void;
  initial?: DraftField[];
  locked?: string[];
}) {
  const [fields, setFields] = useState(props.initial ?? START);
  return (
    <>
      <FieldEditor
        fields={fields}
        onChange={(next) => {
          setFields(next);
          props.onChange(next);
        }}
        fills={{ email: "Email" }}
        lockedTypes={new Set(props.locked ?? [])}
      />
      <FormPreview title="Survey" description={null} fields={fields} />
    </>
  );
}

const questionList = () => screen.getByRole("list", { name: "Questions" });
const labels = () =>
  within(questionList())
    .getAllByRole("listitem")
    .map((item) => item.querySelector("p")?.textContent?.replace(" *", ""));

describe("FieldEditor", () => {
  it("adds a required question with options and shows it in the preview", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithApp(<Editor onChange={onChange} />);
    expect(await screen.findByText("Fills Email")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add question" }));
    await user.click(await screen.findByRole("menuitem", { name: "Dropdown" }));
    const dialog = await screen.findByRole("dialog", { name: "New question" });
    await user.type(within(dialog).getByRole("textbox", { name: "Question" }), "Favourite day");
    await user.click(within(dialog).getByRole("switch", { name: "Required" }));
    const first = within(dialog).getByRole("textbox", { name: "Option 1" });
    await user.clear(first);
    await user.type(first, "Saturday");
    const second = within(dialog).getByRole("textbox", { name: "Option 2" });
    await user.clear(second);
    // Enter in the last option adds another one and moves the focus there.
    await user.type(second, "Sunday{Enter}");
    expect(within(dialog).getByRole("textbox", { name: "Option 3" })).toHaveFocus();
    await user.keyboard("Monday");
    await user.click(within(dialog).getByRole("button", { name: "Move option Monday up" }));
    await user.click(within(dialog).getByRole("button", { name: "Apply" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(labels()).toEqual(["Email", "Topic", "Favourite day"]);
    const added = onChange.mock.lastCall![0] as DraftField[];
    expect(toInputs(added)[2]).toEqual({
      id: added[2]!.id,
      type: "dropdown",
      label: "Favourite day",
      description: null,
      required: true,
      options: [{ label: "Saturday" }, { label: "Monday" }, { label: "Sunday" }],
    });
    // The preview shows the new question as a required select.
    const preview = screen.getByRole("region", { name: "Preview" });
    expect(within(preview).getByText("Favourite day")).toBeInTheDocument();
    expect(within(preview).getByRole("combobox", { name: /Favourite day/ })).toBeInTheDocument();
  });

  it("refuses a question without wording and options with repeated or empty labels", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithApp(<Editor onChange={onChange} />);

    await user.click(await screen.findByRole("button", { name: "Edit Topic" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit question" });
    const question = within(dialog).getByRole("textbox", { name: "Question" });
    await user.clear(question);
    const option = within(dialog).getByRole("textbox", { name: "Option 2" });
    await user.clear(option);
    await user.type(option, "garden");
    await user.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(within(dialog).getByText("Enter a question")).toBeInTheDocument();
    expect(within(dialog).getByText("Each option needs a different label")).toBeInTheDocument();
    expect(question).toHaveAttribute("aria-invalid", "true");
    expect(question).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();

    await user.type(question, "Topic of interest");
    await user.click(within(dialog).getByRole("button", { name: "Remove option garden" }));
    await user.click(within(dialog).getByRole("button", { name: "Remove option Garden" }));
    await user.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(within(dialog).getByText("Add at least one option")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Add option" }));
    await user.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(within(dialog).getByText("Every option needs a label")).toBeInTheDocument();
    await user.keyboard("Yes");
    await user.click(within(dialog).getByRole("button", { name: "Apply" }));

    const fields = onChange.mock.lastCall![0] as DraftField[];
    expect(fields[1]).toMatchObject({ id: "topic", label: "Topic of interest" });
    // Existing options keep their values; new ones get theirs from the server.
    expect(toInputs(fields)[1]!.options).toEqual([{ label: "Yes" }]);
  });

  it("reorders with buttons and offers keyboard dragging, removes questions, and locks answered types", async () => {
    stubApi({});
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithApp(<Editor onChange={onChange} locked={["email"]} />);

    const handle = await screen.findByRole("button", { name: "Drag to reorder Topic" });
    expect(handle).toHaveAttribute("aria-roledescription", "sortable");
    const instructions = document.getElementById(handle.getAttribute("aria-describedby")!);
    expect(instructions).toHaveTextContent("To pick up a question, press Space or Enter.");

    expect(screen.getByRole("button", { name: "Move Email up" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Move Topic up" }));
    expect(labels()).toEqual(["Topic", "Email"]);
    await user.click(screen.getByRole("button", { name: "Move Topic down" }));
    expect(labels()).toEqual(["Email", "Topic"]);

    await user.click(screen.getByRole("button", { name: "Edit Email" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit question" });
    expect(within(dialog).getByRole("combobox", { name: "Type" })).toBeDisabled();
    expect(within(dialog).getByText(/its type can't change/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Remove Topic" }));
    expect(labels()).toEqual(["Email"]);
    expect(onChange.mock.lastCall![0]).toHaveLength(1);
  });

  it("shows an empty state with an add button and read-only lists without controls", async () => {
    stubApi({});
    renderWithApp(<FieldEditor fields={[]} onChange={() => undefined} />);
    expect(await screen.findByText(t("noQuestions"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add question" })).toBeInTheDocument();
    cleanup();
    renderWithApp(<FieldEditor fields={START} onChange={() => undefined} readOnly />);
    expect(await screen.findByText("Topic")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit|Remove|Drag/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add question" })).not.toBeInTheDocument();
  });
});
