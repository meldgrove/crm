import type { Page } from "@playwright/test";
import { waitForMail } from "../support/mailpit";
import { ADMIN, ADMIN_STATE, apiOf, expect, invitePerson, signIn, test, totp, unique } from "./fixtures";

/** Opens a tab of /settings. */
async function openSettings(page: Page, tab: "Profile" | "Preferences" | "Security") {
  await page.goto("/settings");
  await page.getByRole("tab", { name: tab }).click();
}

async function pick(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

async function signOut(page: Page, name: string) {
  await page.getByRole("button", { name }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

test.describe("account settings", () => {
  test.use({ storageState: ADMIN_STATE });

  test("preferences change language, date format, time zone and theme", async ({ page, newSession }) => {
    const { page: me } = await newSession();
    await invitePerson(page, me, { name: unique("Pat Preferences"), role: "Member" });
    const api = apiOf(me.request, test.info().project.use.baseURL!);
    const contact = await api.post("/contacts", { firstName: "Pia", lastName: unique("Prefers") });
    await api.post("/activities", {
      entityType: "contact",
      entityId: contact.id,
      type: "note",
      title: unique("Planning call"),
      occurredAt: "2026-03-05T14:30:00.000Z",
    });

    // Default: year-month-day in UTC.
    await me.goto(`/contacts/${contact.id}?tab=timeline`);
    await expect(me.getByRole("main")).toContainText("2026-03-05");
    await expect(me.getByRole("main")).toContainText("14:30");

    // Day-first in Tokyo time (UTC+9), and the dark appearance, which applies and saves at once.
    await openSettings(me, "Preferences");
    await me.getByRole("radio", { name: "Dark" }).click();
    await expect(me.locator("html")).toHaveClass(/dark/);
    await pick(me, "Date format", /^Day\/month\/year/);
    await me.getByRole("combobox", { name: "Time zone" }).click();
    await me.getByPlaceholder("Search time zones…").fill("Tokyo");
    await me.getByRole("option", { name: /Tokyo/ }).click();
    await me.getByRole("button", { name: "Save preferences" }).click();
    await expect(me.getByText("Preferences saved")).toBeVisible();
    await expect(me.locator("html")).toHaveClass(/dark/);

    await me.goto(`/contacts/${contact.id}?tab=timeline`);
    await expect(me.getByRole("main")).toContainText("05/03/2026");
    await expect(me.getByRole("main")).toContainText("23:30");

    // German switches the interface text.
    await openSettings(me, "Preferences");
    await pick(me, "Language", "Deutsch");
    await me.getByRole("button", { name: "Save preferences" }).click();
    await expect(me.getByRole("heading", { name: "Kontoeinstellungen" })).toBeVisible();
    await expect(me.getByRole("tab", { name: "Vorlieben" })).toBeVisible();
    await expect(me.getByRole("link", { name: "Kontakte" })).toBeVisible();
    await me.goto("/contacts");
    await expect(me.getByRole("heading", { level: 1, name: "Kontakte" })).toBeVisible();
    await expect(me.getByRole("link", { name: "Neuer Kontakt" }).first()).toBeVisible();
    // Built-in fields are translated, too.
    await expect(me.getByRole("columnheader", { name: "Nach E-Mail sortieren" })).toBeVisible();
    await expect(me.getByRole("columnheader", { name: "Nach Verantwortlich sortieren" })).toBeVisible();
    await me.goto(`/contacts/${contact.id}?tab=timeline`);
    await expect(me.locator("#main")).toContainText("Notiz");
    await expect(me.locator("#main")).toContainText("Besprechung erfassen");

    // Back to English and the light theme.
    await me.goto("/settings?tab=preferences");
    await pick(me, "Sprache", "English");
    await me.getByRole("radio", { name: "Hell" }).click();
    await me.getByRole("button", { name: "Vorlieben speichern" }).click();
    await expect(me.getByRole("heading", { name: "Account settings" })).toBeVisible();
    await expect(me.locator("html")).not.toHaveClass(/dark/);
  });

  test("password change, two-factor sign-in and signing out everywhere", async ({ page, newSession }) => {
    // Several sign-ins: the sign-in rate limit may make one wait.
    test.setTimeout(120_000);
    const { page: me } = await newSession();
    const person = await invitePerson(page, me, { name: unique("Sam Secure"), role: "Member" });
    const newPassword = `${person.password}-changed`;

    // Change the password.
    await openSettings(me, "Security");
    await me.getByLabel("Current password").fill(person.password);
    await me.getByLabel("New password", { exact: true }).fill(newPassword);
    await me.getByLabel("Repeat new password").fill(newPassword);
    await me.getByRole("button", { name: "Change password" }).click();
    await expect(me.getByText("Password changed")).toBeVisible();

    // Turn on two-factor with the setup key.
    await me.getByRole("button", { name: "Set up two-factor" }).click();
    await me.getByLabel("Confirm with your password").fill(newPassword);
    await me.getByRole("button", { name: "Continue" }).click();
    const key = (await me.getByLabel("Setup key").inputValue()).replace(/\s/g, "");
    expect(key).toMatch(/^[A-Z2-7]+=*$/);
    await me.getByLabel("3. Enter a code from the app").fill(totp(key));
    await me.getByRole("button", { name: "Turn on two-factor" }).click();
    await expect(me.getByText("Two-factor authentication is on")).toBeVisible();

    // The old password no longer works; the new one asks for a code.
    await signOut(me, person.name);
    await signIn(me, person.email, person.password);
    await expect(me.getByText(/email or password/i)).toBeVisible();
    await signIn(me, person.email, newPassword);
    await expect(me).toHaveURL(/\/login\/two-factor/);
    await me.getByLabel("Code").fill(totp(key));
    await me.getByRole("button", { name: "Verify" }).click();
    await expect(me).toHaveURL(/\/$/);
    await expect(me.getByRole("heading", { level: 1 })).toContainText(person.name.split(" ")[0]!);

    // A second browser signs in too; "sign out everywhere" ends both.
    const { page: other } = await newSession();
    await signIn(other, person.email, newPassword);
    await other.getByLabel("Code").fill(totp(key));
    await other.getByRole("button", { name: "Verify" }).click();
    await expect(other).toHaveURL(/\/$/);

    await openSettings(me, "Security");
    await expect(me.getByRole("button", { name: /^Sign out: / })).toHaveCount(1);
    await me.getByRole("button", { name: "Sign out everywhere" }).click();
    await me.getByRole("alertdialog").getByRole("button", { name: "Sign out everywhere" }).click();
    await expect(me).toHaveURL(/\/login/);
    await other.goto("/contacts");
    await expect(other).toHaveURL(/\/login/);

    // Forgot the password: the emailed link sets a new one.
    const reset = `${newPassword}-reset`;
    await me.getByRole("link", { name: "Forgot your password?" }).click();
    await me.getByLabel("Email").fill(person.email);
    await me.getByRole("button", { name: "Send link" }).click();
    await expect(me.getByRole("alert")).toBeVisible();
    const mail = await waitForMail(person.email, { subject: /reset/i });
    const link = mail.links.find((href) => href.includes("reset-password"));
    expect(link, "reset link in the email").toBeTruthy();
    await me.goto(link!);
    await expect(me.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeVisible();
    await me.getByLabel("New password").fill(reset);
    await me.getByRole("button", { name: "Set password" }).click();
    await expect(me.getByText("Your password is changed.")).toBeVisible();
    await signIn(me, person.email, reset);
    await me.getByLabel("Code").fill(totp(key));
    await me.getByRole("button", { name: "Verify" }).click();
    await expect(me).toHaveURL(/\/$/);
  });

  test("repeated failed sign-ins are slowed down with a clear message", async ({ newSession }) => {
    test.setTimeout(90_000);
    const { page: stranger } = await newSession();
    const tooMany = stranger.getByText("Too many attempts. Wait a minute, then try again.");
    await expect(async () => {
      await stranger.goto("/login");
      await stranger.getByLabel("Email").fill(`nobody-${Date.now()}@example.org`);
      await stranger.getByLabel("Password", { exact: true }).fill("not-the-password");
      await stranger.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(tooMany.or(stranger.getByText("The email or password is wrong."))).toBeVisible();
      await expect(tooMany).toBeVisible({ timeout: 1 });
    }).toPass({ timeout: 30_000 });
    // After the window, signing in works again.
    await expect(async () => {
      await signIn(stranger, ADMIN.email, ADMIN.password);
      await expect(stranger).toHaveURL(/\/$/, { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
  });
});
