import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { ContactPrivacy } from "./privacy";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function review(pendingMail = false) {
  const user = userEvent.setup();
  stubApi({
    "GET /metadata/contact/fields": () => ({ fields: [] }),
    "POST /contacts/one/privacy/preview": () => ({
      revision: "preview",
      items: [
        { key: "profile.firstName", kind: "profile", values: { firstName: "Lee" } },
        {
          key: "answer",
          kind: "unverified",
          values: { form: "Visit", answers: [{ question: "Guest", value: "Bo" }] },
        },
      ],
      activities: 1,
      links: 1,
      sharedEmails: 1,
      privateEmails: 0,
      pendingMail,
    }),
  });
  renderWithApp(<ContactPrivacy id="one" name="Lee" />, { role: "admin" });
  await user.click(await screen.findByRole("button", { name: "Contact privacy" }));
  await screen.findByRole("tab", { name: "Erase" });
  return user;
}

it("keeps export choices separate from verified answers and resets confirmation on changes", async () => {
  const user = await review();
  const match = () => screen.getByRole("checkbox", { name: /Unverified form match/ });
  expect(match()).not.toBeChecked();
  await user.click(match());
  await user.click(screen.getByRole("tab", { name: "Erase" }));
  expect(match()).not.toBeChecked();
  const confirm = screen.getByRole("checkbox", { name: /I verified/ });
  await user.click(confirm);
  expect(screen.getByRole("button", { name: "Anonymize" })).toBeEnabled();
  await user.click(match());
  expect(confirm).not.toBeChecked();
  await user.click(confirm);
  await user.click(screen.getByRole("radio", { name: "Delete permanently" }));
  expect(screen.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
});

it("blocks confirmation while mail is queued", async () => {
  const user = await review(true);
  await user.click(screen.getByRole("tab", { name: "Erase" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/queued mail/);
  expect(screen.queryByRole("checkbox", { name: /I verified/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Anonymize" })).toBeDisabled();
});
