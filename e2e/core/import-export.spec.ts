import { readFile, writeFile } from "node:fs/promises";
import { ADMIN_STATE, adminApi, expect, test } from "./fixtures";

test.describe("import and export", () => {
  test.use({ storageState: ADMIN_STATE });

  test("a contacts CSV is mapped, reviewed with an error row and imported", async ({ page }) => {
    const token = `i${Date.now().toString(36)}`;
    const file = test.info().outputPath("volunteers.csv");
    await writeFile(
      file,
      [
        "First name,Last name,E-mail,Town",
        `Greta,Holm ${token},greta.${token}@example.org,Lübeck`,
        `Jonas,Peters ${token},not-an-email,Kiel`,
        `Wiebke,Sander ${token},wiebke.${token}@example.org,Husum`,
      ].join("\n"),
    );

    await page.goto("/admin/import-export");
    await page.getByRole("button", { name: "Import a CSV file" }).click();
    const wizard = page.getByRole("dialog", { name: "Import from CSV" });
    await expect(wizard).toContainText("Step 1 of 4: Upload");
    await wizard.getByRole("radio", { name: "Contacts" }).check();
    await wizard.getByLabel("CSV file").setInputFiles(file);
    await expect(wizard).toContainText("volunteers.csv: 3 rows, 4 columns");
    await wizard.getByRole("button", { name: "Next" }).click();

    // Map the columns; "Town" needs a hand.
    await expect(wizard).toContainText("Step 2 of 4: Map columns");
    await expect(wizard.getByRole("combobox", { name: "Field for column First name" })).toContainText(
      "First name",
    );
    await expect(wizard.getByRole("combobox", { name: "Field for column E-mail" })).toContainText("Email");
    await wizard.getByRole("combobox", { name: "Field for column Town" }).click();
    await page.getByRole("option", { name: "City", exact: true }).click();
    await wizard.getByRole("button", { name: "Review rows" }).click();

    // Review: one row has an invalid email.
    await expect(wizard).toContainText("Step 3 of 4: Review");
    await expect(wizard).toContainText("2 valid · 0 duplicates · 1 errors");
    const errorRow = wizard.getByRole("row").filter({ hasText: "Error" });
    await expect(errorRow).toHaveCount(1);
    await expect(errorRow).toContainText("2");
    await wizard.getByRole("button", { name: "Import 2 valid rows" }).click();

    await expect(wizard).toContainText("Import finished");
    await expect(wizard).toContainText("2 created · 0 skipped as duplicates · 1 not imported");
    await wizard.getByRole("button", { name: "Close" }).first().click();
    await expect(page.getByRole("table", { name: /latest imports/ })).toContainText("volunteers.csv");

    // The contacts exist with the mapped city.
    await page.goto(`/contacts?q=${token}&columns=name,email,addressCity`);
    await expect(page.getByRole("row")).toHaveCount(3);
    await expect(page.getByRole("row", { name: /Greta Holm/ })).toContainText("Lübeck");
    await expect(page.getByRole("row", { name: /Wiebke Sander/ })).toContainText("Husum");
  });

  test("the full export downloads every record as JSON", async ({ page, browser }) => {
    const token = `x${Date.now().toString(36)}`;
    const { api, dispose } = await adminApi(browser);
    await api.post("/contacts", { firstName: "Export", lastName: token });
    await dispose();

    await page.goto("/admin/import-export");
    await expect(page.getByText("This file contains personal data")).toBeVisible();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download full export (JSON)" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/\.json$/);
    const data = JSON.parse(await readFile((await download.path())!, "utf8"));
    const text = JSON.stringify(data);
    expect(text).toContain(token);
    expect(text).not.toContain("passwordHash");
    await expect(page.getByText("Export downloaded")).toBeVisible();
  });
});
