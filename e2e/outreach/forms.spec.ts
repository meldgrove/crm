import type { Page } from "@playwright/test";
import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail } from "../support/mailpit";
import { api, createContact, unique, type Contact } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

async function addQuestion(
  page: Page,
  type: string,
  label: string,
  options: string[] = [],
  required = false,
) {
  await page.getByRole("button", { name: "Add question" }).first().click();
  await page.getByRole("menuitem", { name: type, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Question", { exact: true }).fill(label);
  for (const [index, option] of options.entries()) {
    const input = dialog.getByRole("textbox", { name: `Option ${index + 1}`, exact: true });
    if ((await input.count()) === 0) await dialog.getByRole("button", { name: "Add option" }).click();
    await input.fill(option);
  }
  if (required) await dialog.getByLabel("Required").check();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toBeHidden();
}

test("a form is built, published, answered on its public page and reviewed by staff", async ({
  page,
  visitor,
  problems,
}) => {
  // The first attempt is refused with field errors (422).
  problems.allow(/\/public\/forms\//, 422);
  const suffix = unique();
  const title = `Volunteer sign-up ${suffix}`;
  const known = await createContact(page, {
    firstName: "Harper",
    lastName: `Known${suffix}`,
    email: uniqueEmail("harper"),
  });
  const before = await api<{ unreadCount: number }>(page, "GET", "/notifications/unread-count");

  // Create with contact mapping: email, first and last name are added and connected.
  await page.goto("/forms");
  await page.getByRole("link", { name: "New form" }).first().click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Description").fill("Tell us when you can help.");
  await page.getByLabel(/Also create or link contacts/).check();
  await page.getByRole("button", { name: "Create form" }).click();
  await expect(page.getByText("Form created")).toBeVisible();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();

  await addQuestion(page, "Single choice", "Which days can you help?", ["Saturday", "Sunday"], true);
  await addQuestion(page, "Number", "How many hours?");
  await addQuestion(page, "Dropdown", "Preferred team", ["Kitchen", "Garden"]);
  await addQuestion(page, "Long text", "Anything else?");
  await addQuestion(page, "Checkbox", "Send me news");
  const preview = page
    .getByRole("region", { name: "Preview" })
    .or(page.locator("section").filter({ hasText: "How the public page looks" }));
  await expect(preview.getByText("Which days can you help?")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Questions saved")).toBeVisible();

  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByLabel("Contact field for Email")).toContainText("Email");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Form published")).toBeVisible();

  await page.getByRole("tab", { name: "Share" }).click();
  const link = await page.getByLabel("Public link").inputValue();
  expect(link).toMatch(/\/public\/forms\/volunteer-sign-up-/);
  const path = new URL(link).pathname;

  // A new address: validation errors keep the values, then the thank-you page.
  const newEmail = uniqueEmail("signup");
  await visitor.goto(path);
  await expect(visitor.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await visitor.getByLabel("First name").fill("Avery");
  await visitor.getByLabel("Email").fill("not-an-address");
  await visitor.getByLabel("How many hours?").fill("4");
  await expect(visitor.getByText("Security check complete.")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByRole("alert").first()).toBeVisible();
  await expect(visitor.getByLabel("First name")).toHaveValue("Avery");
  await expect(visitor.getByLabel("How many hours?")).toHaveValue("4");
  await visitor.getByLabel("Email").fill(newEmail);
  await visitor.getByLabel("Last name").fill(`Signup${suffix}`);
  await visitor.getByLabel("Sunday").check();
  await visitor.getByLabel("Preferred team").selectOption({ label: "Garden" });
  await visitor.getByLabel("Anything else?").fill("I can bring tools.");
  await visitor.getByLabel("Send me news").check();
  await expect(visitor.getByText("Security check complete.")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText(/Thank you/).first()).toBeVisible();

  // A known address links the contact without changing it.
  await visitor.goto(path);
  await visitor.getByLabel("First name").fill("Somebody");
  await visitor.getByLabel("Last name").fill("Else");
  await visitor.getByLabel("Email").fill(known.email!);
  await visitor.getByLabel("Saturday").check();
  await expect(visitor.getByText("Security check complete.")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText(/Thank you/).first()).toBeVisible();
  const unchanged = await api<Contact>(page, "GET", `/contacts/${known.id}`);
  expect(unchanged.firstName).toBe("Harper");
  expect(unchanged.lastName).toBe(`Known${suffix}`);

  // Submissions: outcomes, detail and export.
  await page.getByRole("tab", { name: /Submissions/ }).click();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "Unverified match" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "New contact" })).toHaveCount(1);
  await rows
    .filter({ hasText: "New contact" })
    .getByRole("button", { name: /Open submission from/ })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("I can bring tools.")).toBeVisible();
  await expect(sheet.getByText("Sunday")).toBeVisible();
  await expect(sheet.getByText("Garden", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = await (
    await import("node:fs/promises")
  ).readFile((await (await downloadPromise).path())!, "utf8");
  expect(csv).toContain("Which days can you help?");
  expect(csv).toContain(newEmail);
  expect(csv).toContain(known.email!);

  // The new contact exists; the owner was notified.
  const created = await api<{ items: { values: Record<string, unknown> }[] }>(
    page,
    "GET",
    `/contacts?q=${encodeURIComponent(newEmail)}`,
  );
  expect(created.items[0]?.values.name).toBe(`Avery Signup${suffix}`);
  await page.reload();
  const bell = page.getByRole("button", { name: /Notifications, \d+ unread/ });
  await expect(bell).toBeVisible();
  expect(before.unreadCount).toBeGreaterThanOrEqual(0);
  await bell.click();
  const item = page
    .getByRole("list", { name: "Notifications" })
    .getByRole("listitem")
    .filter({ hasText: title });
  await expect(item.first()).toContainText("New form response");
  await item.first().getByRole("button", { name: "Mark as read" }).click();
  await expect(item.first().getByRole("button", { name: "Mark as read" })).toBeHidden();
});

test("the embedded form has no header and footer, and closed forms say so", async ({ page, visitor }) => {
  const suffix = unique();
  const form = await api<{ id: string; slug: string }>(page, "POST", "/forms", {
    title: `Feedback ${suffix}`,
    fields: [{ type: "long_text", label: "Your feedback", required: true }],
  });
  await api(page, "POST", `/forms/${form.id}/publish`, {});

  await visitor.goto(`/public/forms/${form.slug}?embed=1`);
  await expect(visitor.getByRole("heading", { name: `Feedback ${suffix}` })).toBeVisible();
  await expect(visitor.getByRole("banner")).toHaveCount(0);
  await expect(visitor.getByRole("contentinfo")).toHaveCount(0);
  await visitor.getByLabel("Your feedback").fill("Lovely afternoon.");
  await expect(visitor.getByText("Security check complete.")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText(/Thank you/).first()).toBeVisible();
  await expect(visitor.getByRole("banner")).toHaveCount(0);

  await api(page, "POST", `/forms/${form.id}/close`, {});
  await visitor.goto(`/public/forms/${form.slug}`);
  await expect(visitor.getByText(/isn't accepting responses|not accepting responses/)).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Submit" })).toHaveCount(0);
});

test("staff close and reopen a form, remove an answered question, delete a submission and duplicate", async ({
  page,
  visitor,
  problems,
}) => {
  problems.allow(/\/public\/forms\//, 410);
  const suffix = unique();
  const form = await api<{ id: string; slug: string; fields: { id: string; label: string }[] }>(
    page,
    "POST",
    "/forms",
    {
      title: `Workshop ideas ${suffix}`,
      captcha: false,
      fields: [
        { type: "short_text", label: "Idea", required: true },
        { type: "long_text", label: "Why", required: false },
      ],
    },
  );
  await api(page, "POST", `/forms/${form.id}/publish`, {});
  for (const idea of ["Bike repair", "Seed swap"]) {
    await visitor.goto(`/public/forms/${form.slug}`);
    await visitor.getByLabel("Idea").fill(idea);
    await visitor.getByLabel("Why").fill(`Because ${idea.toLowerCase()} helps.`);
    await visitor.getByRole("button", { name: "Submit" }).click();
    await expect(visitor.getByText(/Thank you/).first()).toBeVisible();
  }

  // Close: the page says so; reopen.
  await page.goto(`/forms/${form.id}`);
  await page.getByRole("button", { name: "Close form" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Close form" }).click();
  await expect(page.getByText("Form closed: it no longer accepts responses")).toBeVisible();
  await visitor.goto(`/public/forms/${form.slug}`);
  await expect(visitor.getByText(/accepting responses/)).toBeVisible();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByText("Form reopened")).toBeVisible();

  // Removing an answered question keeps its answers.
  await page.getByRole("button", { name: "Remove Why" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Questions saved")).toBeVisible();
  await expect(page.getByText("1 removed questions keep their answers")).toBeVisible();
  await page.getByRole("tab", { name: /Submissions/ }).click();
  const rows = page.getByRole("row").filter({ hasText: "Bike repair" });
  await rows.getByRole("button", { name: /Open submission from/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Because bike repair helps.")).toBeVisible();
  await expect(sheet.getByText(/removed question/)).toBeVisible();

  // Delete the submission.
  await sheet.getByRole("button", { name: "Delete submission" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete submission" }).click();
  await expect(page.getByText("Submission deleted")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Bike repair" })).toHaveCount(0);
  await expect(page.getByText("1 submission", { exact: true })).toBeVisible();

  // Duplicate: a draft copy with the remaining question.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByText("Copy created")).toBeVisible();
  await expect(page.getByText("Draft", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(`Workshop ideas ${suffix}`);
  await expect(page.getByText("Idea").first()).toBeVisible();
});
