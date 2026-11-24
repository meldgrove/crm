import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("an administrator sets up an SMTP account and sends a test email", async ({ page }) => {
  const name = `Outbox ${Date.now().toString(36)}`;
  await page.goto("/admin/email-accounts");
  await expect(page.getByRole("heading", { name: "Email accounts", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Add account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Sender name").fill("Example Nonprofit");
  await dialog.getByLabel("Sender address").fill("outreach@example.org");
  await dialog.getByLabel("Server", { exact: true }).fill("localhost");
  await dialog.getByLabel("Security").click();
  await page.getByRole("option", { name: "None (development only)" }).click();
  await dialog.getByLabel("Port", { exact: true }).fill("1025");
  await dialog.getByLabel("Default account").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Account saved")).toBeVisible();
  await expect(dialog).toBeHidden();

  const card = page.locator('[data-slot="card"]').filter({ hasText: name });
  await expect(card.getByText("Default", { exact: true })).toBeVisible();
  await expect(card).toContainText("localhost:1025");

  await card.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Send test email" }).click();
  await expect(page.getByText("Test passed")).toBeVisible();
  await expect(page.getByText("A test message was sent to admin@example.org.")).toBeVisible();
  const mail = await waitForMail("admin@example.org", { subject: new RegExp(`Test message: ${name}`) });
  expect(mail.text).toContain(name);
});

test("an administrator sets the system email and sends a test email", async ({ page, problems }) => {
  problems.allow(/\/api\/v1\/system-email$/, 422);
  await page.goto("/admin/email-accounts");
  const card = page.locator('[data-slot="card"]').filter({ hasText: "System email" });
  await card.getByRole("button", { name: "Replace" }).click();
  await card.getByLabel("SMTP URL").fill("https://smtp.example.org");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("The URL must start with smtps:// or smtp://")).toBeVisible();
  await card.getByLabel("SMTP URL").fill("smtp://localhost:1025");
  await card.getByLabel("Sender").fill("Example Nonprofit <system@example.org>");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("System email saved")).toBeVisible();
  await expect(card.getByText("Stored (smtp://localhost:1025)")).toBeVisible();

  await card.getByRole("button", { name: "Send test email" }).click();
  await expect(page.getByText("Test passed")).toBeVisible();
  const mail = await waitForMail("admin@example.org", { subject: /Test message: system email/ });
  expect(mail.text).toContain("through the system email");
});

test("an administrator suppresses an address and allows it again", async ({ page }) => {
  const email = uniqueEmail("suppressed");
  await page.goto("/admin/email-accounts?tab=suppressions");
  await page.getByRole("button", { name: "Suppress address" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByRole("button", { name: "Suppress address" }).click();
  await expect(page.getByText("Address suppressed")).toBeVisible();

  await page.getByRole("searchbox", { name: "Search" }).fill(email);
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toBeVisible();
  await expect(row.getByText("Manual")).toBeVisible();

  await row.getByRole("button", { name: "Allow again" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Allow again" }).click();
  await expect(page.getByText("Address can receive mailings again")).toBeVisible();
  await expect(row).toBeHidden();
});
