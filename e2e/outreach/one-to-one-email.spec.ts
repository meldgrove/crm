import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { createContact, unique } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("templates are created, edited and previewed", async ({ page }) => {
  const name = `Welcome ${unique()}`;
  const email = uniqueEmail("rowan");
  await createContact(page, { firstName: "Rowan", lastName: "Template", email });
  await page.goto("/emails/templates");
  await expect(page.getByRole("heading", { name: "Email templates", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New template" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Category").fill("Welcome");
  await dialog.getByLabel("Subject").fill("Hello {{contact.firstName}}");
  const editor = dialog.getByRole("textbox", { name: "Message" });
  await editor.click();
  await editor.pressSequentially("Dear {{contact.name}}, welcome to {{sender.organization}}.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Template saved")).toBeVisible();

  const item = page.getByRole("listitem").filter({ hasText: name });
  await expect(item).toContainText("Hello {{contact.firstName}}");
  await item.getByRole("button", { name }).click();
  await dialog.getByLabel("Subject").fill("Hello {{contact.firstName}}!");
  await dialog.getByRole("tab", { name: "Preview" }).click();
  await dialog.getByLabel("Preview for").click();
  await page.keyboard.type(email);
  await page.getByRole("option", { name: new RegExp(`Rowan Template`) }).click();
  await expect(dialog.getByText("Hello Rowan!")).toBeVisible();
  const frame = dialog.frameLocator("iframe");
  await expect(frame.getByText("Dear Rowan Template, welcome to Example Nonprofit.")).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Template saved")).toBeVisible();
  await expect(item).toContainText("Hello {{contact.firstName}}!");
});

test("a member writes an email to a contact with a template", async ({ page }) => {
  const suffix = unique();
  const email = uniqueEmail("quinn");
  const contact = await createContact(page, { firstName: "Quinn", lastName: `Writer${suffix}`, email });
  const template = `Invitation ${suffix}`;
  await page.goto("/emails/templates");
  await page.getByRole("button", { name: "New template" }).first().click();
  const templateDialog = page.getByRole("dialog");
  await templateDialog.getByLabel("Name").fill(template);
  await templateDialog.getByLabel("Subject").fill("An invitation for {{contact.firstName}}");
  const templateEditor = templateDialog.getByRole("textbox", { name: "Message" });
  await templateEditor.click();
  await templateEditor.pressSequentially("Hi {{contact.firstName}}, come to our open day. {{sender.name}}");
  await templateDialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Template saved")).toBeVisible();

  await page.goto(`/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Send email" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Write email" })).toBeVisible();
  await dialog.getByLabel("Template").click();
  await page.getByRole("option", { name: template }).click();
  await expect(dialog.getByLabel("Subject")).toHaveValue("An invitation for {{contact.firstName}}");
  await dialog.getByRole("tab", { name: "Preview" }).click();
  await expect(dialog.getByText("An invitation for Quinn")).toBeVisible();
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Email queued for sending")).toBeVisible();

  const mail = await waitForMail(email, { subject: /An invitation for Quinn/ });
  expect(mail.text).toContain("Hi Quinn, come to our open day. Avery Admin");

  // The sent message appears on the contact's timeline and in the email log.
  await page.getByRole("tab", { name: "Timeline" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("An invitation for Quinn").first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.goto("/emails");
  await page.getByRole("searchbox").fill(email);
  const row = page.getByRole("listitem").filter({ hasText: email });
  await expect(row).toContainText("An invitation for Quinn");
  await row.getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: "An invitation for Quinn" })).toBeVisible();
  await expect(page.frameLocator("iframe").getByText("Hi Quinn, come to our open day.")).toBeVisible();
});

test("unknown merge fields and personal fields for several recipients are refused with a clear message", async ({
  page,
  problems,
}) => {
  problems.allow(/\/api\/v1\/(email-templates|emails\/send)$/, 422);
  await page.goto("/emails/templates");
  await page.getByRole("button", { name: "New template" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(`Broken ${unique()}`);
  await dialog.getByLabel("Subject").fill("Hello {{first_name}}");
  const editor = dialog.getByRole("textbox", { name: "Message" });
  await editor.click();
  await editor.pressSequentially("Body");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/first_name/).first()).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Subject")).toHaveValue("Hello {{first_name}}");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Contact fields need exactly one recipient.
  await page.goto("/emails");
  await page.getByRole("button", { name: "Write email" }).click();
  const compose = page.getByRole("dialog");
  const to = compose.getByLabel("To", { exact: true });
  await to.fill(uniqueEmail("first"));
  await to.press("Enter");
  await to.fill(uniqueEmail("second"));
  await to.press("Enter");
  await compose.getByLabel("Subject").fill("Hello {{contact.firstName}}");
  const body = compose.getByRole("textbox", { name: "Message" });
  await body.click();
  await body.pressSequentially("Hi all");
  await compose.getByRole("button", { name: "Send" }).click();
  await expect(compose.getByText(/one recipient|single recipient|exactly one/i).first()).toBeVisible();
  await expect(compose).toBeVisible();
});
