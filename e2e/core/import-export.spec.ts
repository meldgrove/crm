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

  test("repeats a CSV, previews changes and retries a lost commit response", async ({ page }) => {
    const source = `sheet-${Date.now().toString(36)}`;
    await page.goto("/admin/import-export");
    const wizard = page.getByRole("dialog", { name: "Import from CSV" });
    const review = async (rows: string) => {
      await page.getByRole("button", { name: "Import a CSV file" }).click();
      await wizard.getByRole("checkbox", { name: "Create and update records by source ID" }).check();
      await wizard.getByLabel("Source", { exact: true }).fill(source);
      await wizard.getByLabel("CSV file").setInputFiles({
        name: "team.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Record ID,First name,City\n" + rows),
      });
      await wizard.getByRole("button", { name: "Next" }).click();
      await wizard.getByRole("button", { name: "Review rows" }).click();
      await expect(wizard).toContainText("Step 3 of 4");
    };
    const close = async () => {
      await expect(wizard).toContainText("Import finished");
      await wizard.getByRole("button", { name: "Close" }).first().click();
    };
    await review("001,Lee,Leeds\n002,Kim,York");
    await expect(wizard).toContainText("2 new · 0 to update");
    await wizard.getByRole("button", { name: "Import 2 valid rows" }).click();
    await close();
    await page.setViewportSize({ width: 360, height: 800 });
    await review("001,Lee,Bath\n002,Kim,York\n003,Jo,Exeter\n004,Pat,Hull\n004,Sam,Hull");
    await expect(wizard).toContainText("1 new · 1 to update · 1 unchanged · 2 errors");
    await expect(wizard).toContainText("City · Leeds → Bath");
    await expect(wizard.getByText("This record ID appears more than once in the file.")).toHaveCount(2);
    await page.route(
      "**/imports/contact/commit",
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort();
      },
      { times: 1 },
    );
    await wizard.getByRole("button", { name: "Import 3 valid rows" }).click();
    await wizard.getByRole("button", { name: "Retry the remaining 3 rows" }).click();
    await expect(wizard).toContainText("1 created · 1 updated · 1 unchanged · 2 not imported");
    await close();
    await expect(
      page
        .getByRole("table", { name: /latest imports/ })
        .getByRole("row")
        .nth(1),
    ).toContainText(source);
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
