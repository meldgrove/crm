import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

type Api = Awaited<ReturnType<typeof adminApi>>["api"];

/** One record of each type, created through the API: its id. */
const RECORDS: { path: string; create: (api: Api) => Promise<string> }[] = [
  {
    path: "contacts",
    create: async (api) =>
      (await api.post("/contacts", { firstName: "Removed", lastName: unique("Contact") })).id,
  },
  {
    path: "organizations",
    create: async (api) => (await api.post("/organizations", { name: unique("Removed organization") })).id,
  },
  {
    path: "deals",
    create: async (api) => {
      const pipeline = await api.post("/pipelines", {
        name: unique("Removed pipeline"),
        stages: [{ name: "Lead" }],
      });
      const deal = await api.post("/deals", {
        title: unique("Removed deal"),
        pipelineId: pipeline.id,
        stageId: pipeline.stages[0]!.id,
      });
      return deal.id;
    },
  },
  {
    path: "events",
    create: async (api) =>
      (await api.post("/events", { title: unique("Removed event"), startAt: "2030-05-04T09:00:00.000Z" })).id,
  },
  {
    path: "meetings",
    create: async (api) =>
      (await api.post("/meetings", { title: unique("Removed meeting"), startAt: "2030-05-04T09:00:00.000Z" }))
        .id,
  },
];

test.describe("deleted records", () => {
  test.use({ storageState: ADMIN_STATE });

  for (const { path, create } of RECORDS) {
    test(`a deleted record of ${path} can be read, not changed`, async ({ page, browser }) => {
      const { api, dispose } = await adminApi(browser);
      const id = await create(api);

      // Before: the edit link and inline editing.
      await page.goto(`/${path}/${id}`);
      await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Edit / }).first()).toBeVisible();

      await api.delete(`/${path}/${id}`);
      await dispose();
      await page.goto(`/${path}/${id}`);
      await expect(page.getByText(/ is deleted\./)).toBeVisible();
      await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0);
      await expect(page.getByRole("checkbox", { name: /^Edit / })).toHaveCount(0);

      // The edit page refuses it too.
      await page.goto(`/${path}/${id}/edit`);
      await expect(page.getByText("You don't have permission to do this.")).toBeVisible();
    });
  }
});
