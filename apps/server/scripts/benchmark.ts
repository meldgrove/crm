/** Opt-in measurements on a temporary database, through the ordinary authenticated API. */
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { withTemporaryDatabase } from "../src/test/temporary-database";
import { getDb, getPool } from "../src/db/client";
import { runAllMigrations } from "../src/db/migrate";
import { staffPolicies } from "../src/db/schema";
import { createUser, request, signIn } from "../src/test/helpers";

async function seed(owner: string, count: number) {
  const pool = getPool();
  // Repeated prefixes exercise duplicate matching without putting every name in one block.
  const stems =
    "Al Ar An Ad Be Bo Br Ca Co Ch Da De El Ed Em Er Fr Fa Fe Ge Gi Gr Ha He Ho In Is Ja Jo Ju Ka Ki La Le Li Lu Ma Mi Mo Na Ni No Ol Or Pa Pe Qu Ra Re Ri Sa Se Si So Ta Te Th Ul Va Vi Wi Za".split(
      " ",
    );
  const ends = "rian lla men rita ne na ry nton ria lia ren da ian la ndra niel rick lina on ny".split(" ");
  const names =
    "berg field mill wood land beck son ing er ton man ford well ley stone en smith ner king stead hart".split(
      " ",
    );
  const rows = Array.from({ length: count }, (_, i) => ({
    first: stems[i % stems.length]! + ends[(i * 7 + Math.floor(i / stems.length)) % ends.length]!,
    last:
      stems[(i * 11 + Math.floor(i / 17)) % stems.length]! +
      names[(i * 13 + Math.floor(i / 7)) % names.length]!,
    email: "test" + i + "@example.org",
  }));
  await pool.query(
    `
    insert into contacts(first_name,last_name,email,owner_id,search_text)
    select first,last,email,$1,crm_fold(concat_ws(' ', first,last,email))
    from json_to_recordset($2::json) as a(first text,last text,email text)`,
    [owner, JSON.stringify(rows)],
  );
  await pool.query(`
    insert into activities(entity_type,entity_id,type,title,actor_kind,occurred_at)
    select 'contact',id,'note','Example','user',now() - row_number() over () * interval '1 minute'
    from contacts`);
  const pipelineId = randomUUID();
  await pool.query("insert into pipelines (id,name) values ($1,'Example')", [pipelineId]);
  await pool.query(
    `insert into pipeline_stages (name, pipeline_id) values ('New',$1),('Proposal',$1),('Review',$1)`,
    [pipelineId],
  );
  await pool.query(
    `
    insert into deals(title,currency,pipeline_id,stage_id,owner_id,amount,probability,search_text)
    select 'Offer '||i,'EUR',$1,id,$2,i,50,'offer '||i from pipeline_stages,generate_series(1,$3::int) i`,
    [pipelineId, owner, Math.floor(count / 30)],
  );
  await pool.query("vacuum analyze contacts");
  await pool.query("analyze activities");
  await pool.query("analyze deals");
  return pipelineId;
}

async function measure(cookie: string, label: string, path: string, samples = 20) {
  const times: number[] = [];
  let body: unknown;
  for (let i = 0; i < samples + (samples > 1 ? 1 : 0); i++) {
    const start = performance.now();
    const response = await request("GET", "/api/v1/" + path, { cookie });
    const elapsed = performance.now() - start;
    if (response.status !== 200) throw new Error(`${label} returned ${response.status}`);
    body = response.body;
    if (i || samples === 1) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const ms = (p: number) => Math.round(times[Math.ceil(times.length * p) - 1]!);
  const result = samples === 1 ? `${ms(1)} ms` : `median ${ms(0.5)} ms, p95 ${ms(0.95)} ms`;
  const target = samples === 1 ? 10000 : 250;
  process.stdout.write(`${label}: ${result}\n`);
  if (process.argv.includes("--check") && ms(0.95) > target) {
    process.stderr.write(`${label} exceeded ${target} ms\n`);
    process.exitCode = 1;
  }
  return body;
}

const size = Number(process.argv.slice(2).find((arg) => arg !== "--check") ?? 50000);
if (!Number.isInteger(size) || size < 1000 || size > 100000)
  throw new Error("Choose 1000 to 100000 contacts");
await withTemporaryDatabase(async () => {
  await runAllMigrations();
  await getDb()
    .insert(staffPolicies)
    .values({ policy: { mode: "migration" } });
  const password = randomUUID();
  const user = await createUser({ password });
  const cookie = await signIn(user.email, password);
  const pipeline = await seed(user.id, size);
  process.stdout.write(`${size} contacts, ${size} notes, ${Math.floor(size / 30) * 3} deals\n`);
  assert.partialDeepStrictEqual(await measure(cookie, "Contacts", "contacts"), { total: size });
  assert.partialDeepStrictEqual(await measure(cookie, "Dashboard", "dashboard"), {
    counts: { contacts: size },
    recentActivity: [{ title: "Example" }],
  });
  assert.partialDeepStrictEqual(await measure(cookie, "Global search", "search?q=ma"), {
    results: [{ type: "contact" }],
  });
  assert.partialDeepStrictEqual(await measure(cookie, "Email lookup", "search?q=test567%40example.org"), {
    results: [{ type: "contact" }],
  });
  assert.partialDeepStrictEqual(await measure(cookie, "Deal board", "deals/board?pipelineId=" + pipeline), {
    columns: [{ count: Math.floor(size / 30) }],
  });
  assert.partialDeepStrictEqual(await measure(cookie, "Duplicate review", "contacts/duplicates", 1), {
    items: [{ reason: "similar_name" }],
  });
});
