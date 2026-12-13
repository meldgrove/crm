// Only for a disposable database used by the legacy credential browser suite.
import { env } from "node:process";
import { URL } from "node:url";
import pg from "pg";
import { hashPassword } from "better-auth/crypto";
import { ADMIN } from "./support/accounts.ts";

const url = new URL(env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
  throw new Error("The browser test fixture requires a local database.");
}
const client = new pg.Client({ connectionString: url.href });
await client.connect();
try {
  await client.query("BEGIN");
  const result = await client.query(`
    insert into staff_policies (policy)
    select '{"mode":"migration"}'::jsonb
    where not exists (select 1 from users) and not exists (select 1 from staff_policies)
  `);
  if (!result.rowCount) throw new Error("The browser test fixture requires an empty database.");
  // Only this disposable fixture gets a superadmin. Production setup
  // creates an ordinary administrator and requires operator designation.
  const { rows } = await client.query(
    "INSERT INTO users (name, email, email_verified, role) VALUES ($1,$2,true,'superadmin') RETURNING id",
    [ADMIN.name, ADMIN.email],
  );
  await client.query(
    "INSERT INTO accounts (account_id,provider_id,user_id,password) VALUES ($1::uuid::text,'credential',$1::uuid,$2)",
    [rows[0].id, await hashPassword(ADMIN.password)],
  );
  await client.query(
    "INSERT INTO settings (key,value) VALUES ('organizationName',to_jsonb($1::text)) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
    [ADMIN.organizationName],
  );
  await client.query("COMMIT");
} finally {
  await client.end();
}
