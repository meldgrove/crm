import { expect, test } from "@playwright/test";
import { ADMIN, ADMIN_STATE } from "./support/accounts";

test.describe("signed in", () => {
  test.use({ storageState: ADMIN_STATE });

  test("the home page greets the administrator", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(ADMIN.name.split(" ")[0]!);
  });
});

test("the sign-in page signs people in", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText(ADMIN.organizationName)).toHaveText(
    `Use your ${ADMIN.organizationName} account.`,
  );
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/");
});
