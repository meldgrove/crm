import { expect, test } from "@playwright/test";
import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";

test.use({ storageState: ADMIN_STATE });

test("publish an event, verify a public booking by email and check in", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const title = "Community workshop " + Date.now();
  const address = uniqueEmail("workshop");
  const inHours = (hours: number) => new Date(Date.now() + hours * 3600000).toISOString().slice(0, 16);
  await page.goto("/events?create=true");
  await page.getByLabel("Event name").fill(title);
  await page.getByLabel("Who can register?").selectOption({ label: "Anyone with the public link" });
  await page.getByLabel("Session name").fill("Morning session");
  await page.getByLabel("Start", { exact: true }).fill(inHours(72));
  await page.getByLabel("End", { exact: true }).fill(inHours(74));
  await page.getByLabel("Location", { exact: true }).fill("Town hall");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("link", { name: "Public registration page" })).toBeVisible();
  const id = new URL(page.url()).searchParams.get("event");
  const guest = await browser.newPage({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  });
  try {
    await guest.goto(
      (await page.getByRole("link", { name: "Public registration page" }).getAttribute("href"))!,
    );
    await guest.getByLabel("Name", { exact: true }).fill("Alex Guest");
    await guest.getByLabel("Email", { exact: true }).fill(address);
    await guest.getByRole("button", { name: "Register", exact: true }).click();
    await expect(guest.getByText(/Request received/)).toBeVisible();
    const mail = await waitForMail(address, { subject: /Confirm registration/, timeoutMs: 80000 });
    const link = mail.links.find((value) => value.includes("/e/" + id + "#"));
    expect(link).toBeTruthy();
    await guest.goto(link!);
    await guest.getByRole("button", { name: "Confirm registration" }).click();
    await expect(guest.getByText(/Your place is confirmed/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(address, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Undo check-in" })).toBeVisible();
  } finally {
    await guest.close();
  }
});
