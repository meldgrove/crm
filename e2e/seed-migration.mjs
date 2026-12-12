// Only for a disposable database used by the legacy credential browser suite.
import { env } from "node:process";
import { URL } from "node:url";
import pg from "pg";

const url = new URL(env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
  throw new Error("The browser test fixture requires a local database.");
}
const client = new pg.Client({ connectionString: url.href });
await client.connect();
try {
  const result = await client.query(`
    insert into staff_policies (policy)
    select '{"mode":"migration"}'::jsonb
    where not exists (select 1 from users) and not exists (select 1 from staff_policies)
  `);
  if (!result.rowCount) throw new Error("The browser test fixture requires an empty database.");
} finally {
  await client.end();
}
