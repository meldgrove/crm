import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetConfigForTests } from "../config";
import { decryptSecret, encryptSecret } from "../core/crypto";
import { envelope, FORMATS, parseKeys } from "../core/envelope";
import { getDb, getPool } from "../db/client";
import { changeSystemEmail, sealSmtpUrl } from "../email/system-email";
import { createUser, resetDatabase } from "../test/helpers";
import { runCli } from "./main";

const OLD = process.env.ENCRYPTION_KEY!;
const NEW = Buffer.alloc(32, 8).toString("base64");

function useKeys(value: string) {
  process.env.ENCRYPTION_KEY = value;
  resetConfigForTests();
}

/** Every value of `encryptSecret`, found by looking at every column of the database. */
async function sealedValues() {
  const { rows: columns } = await getPool().query<{ table: string; column: string }>(
    `SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
     WHERE table_schema = 'public' AND data_type IN ('text', 'jsonb')`,
  );
  const found: string[] = [];
  for (const { table, column } of columns) {
    const { rows } = await getPool().query<{ value: string }>(
      `SELECT "${column}"::text AS value FROM "${table}" WHERE "${column}"::text ~ 'v[12]:'`,
    );
    for (const { value } of rows)
      for (const [stored] of value.matchAll(/v[12]:[\w+/=:-]+/g)) found.push(stored);
  }
  return found.toSorted();
}

/** One value in every column that can hold one. */
async function seed() {
  const user = await createUser({ role: "admin" });
  const sql = (text: string, ...values: unknown[]) => getPool().query(text, values);
  const value = JSON.stringify({ smtpUrlEncrypted: encryptSecret("smtp://"), smtpUrlHint: "smtp" });
  await sql("INSERT INTO settings (key, value) VALUES ('systemEmail', $1)", value);
  await sql(
    `INSERT INTO email_accounts (name, from_name, from_email, smtp_host, smtp_password_encrypted, imap_password_encrypted)
     VALUES ('a', 'a', 'a@example.org', 'h', $1, $2)`,
    encryptSecret("smtp"),
    encryptSecret("imap"),
  );
  await sql(
    "INSERT INTO webhook_subscriptions (name, url, secret_encrypted) VALUES ('a', $1, $2)",
    encryptSecret("https://hooks.example.org/token"),
    encryptSecret("signing"),
  );
  await sql(
    `WITH source AS (INSERT INTO attendance_sources (provider, account, secret, webhook_secret)
       VALUES ('zoom', 'a', $1, $2) RETURNING id),
     occurrence AS (INSERT INTO attendance_occurrences (source_id, ref, occurred_at, source_url)
       SELECT id, 'r', now(), 'https://example.org' FROM source RETURNING id)
     INSERT INTO attendance_evidence (occurrence_id, participant_ref, revision, state, email)
       SELECT id, 'p', 1, 'pending', $3 FROM occurrence`,
    encryptSecret("zoom"),
    encryptSecret("zoom webhook"),
    encryptSecret("guest@example.org"),
  );
  await sql(
    "INSERT INTO hubspot_runs (hub_id, secret, owners, properties) VALUES ('1', $1, '{}', '{}')",
    encryptSecret("hubspot"),
  );
  await sql(
    "INSERT INTO sessions (token, user_id, expires_at, native_logout_url) VALUES ('t', $1, now(), $2)",
    user.id,
    encryptSecret("logout"),
  );
  await sql(
    `INSERT INTO app_switch_links (session_id, kind, origin, peer, digest, expires_at, proof)
     SELECT id, 'a', 'o', 'p', 'd', now(), $1 FROM sessions`,
    encryptSecret("link"),
  );
}

async function rotate() {
  let output = "";
  const write = (text: string) => void (output += text);
  const code = await runCli(["rotate-secrets"], { readStdin: async () => "", out: write, err: write });
  return { code, output };
}

describe("cli rotate-secrets", () => {
  beforeEach(resetDatabase);
  afterEach(() => useKeys(OLD));

  it("moves every stored credential to the first key, so the old one can go", async () => {
    await seed();
    const plain = (await sealedValues()).map(decryptSecret).toSorted();
    expect(plain).toHaveLength(11);
    useKeys(`${NEW},${OLD}`);
    expect(await rotate()).toMatchObject({
      code: 0,
      output: expect.stringContaining("Encrypted again: 11."),
    });
    expect(await rotate()).toMatchObject({ code: 0, output: expect.stringContaining("Encrypted again: 0.") });
    useKeys(NEW);
    expect((await sealedValues()).map(decryptSecret).toSorted()).toEqual(plain);
  });

  it("writes the format earlier releases read, and reads the next one", () => {
    expect(encryptSecret("secret")).toMatch(/^v1:/);
    expect(decryptSecret(envelope(FORMATS, "v2").encrypt(parseKeys(OLD), "secret"))).toBe("secret");
  });

  it("saves a kept SMTP server with the first key", async () => {
    await getDb().transaction((tx) =>
      changeSystemEmail(tx, null, (stored) => ({ ...stored, ...sealSmtpUrl("smtp://relay.example.org") })),
    );
    useKeys(`${NEW},${OLD}`);
    await getDb().transaction((tx) =>
      changeSystemEmail(tx, null, (stored) => ({ ...stored, from: "crm@example.org" })),
    );
    useKeys(NEW);
    expect((await sealedValues()).map(decryptSecret)).toEqual(["smtp://relay.example.org"]);
  });

  it("reports what no key opens, and leaves it", async () => {
    await seed();
    const before = await sealedValues();
    useKeys(NEW);
    expect(await rotate()).toMatchObject({ code: 1, output: expect.stringContaining("Cannot be read: ") });
    expect(await sealedValues()).toEqual(before);
  });

  it("reports a damaged credential, but no other text that looks like one", async () => {
    const save = (value: object) =>
      getPool().query(
        "INSERT INTO settings (key, value) VALUES ('example', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
        [JSON.stringify(value)],
      );
    const sealed = encryptSecret("secret");
    // As 0.2.3 stored it; the worker encrypts it when it starts.
    await getPool().query(
      "INSERT INTO webhook_subscriptions (name, url, secret_encrypted) VALUES ('a', 'https://example.org', $1)",
      [sealed],
    );
    await save({ name: "v1:ops:eu:team", smtpUrlEncrypted: sealed });
    expect(await rotate()).toMatchObject({ code: 0 });
    for (const damaged of [
      "https://example.org",
      sealed.slice(1),
      `v2:${sealed.slice(3, 30)}\n${sealed.slice(30)}`,
    ]) {
      await save({ name: "v1:ops:eu:team", smtpUrlEncrypted: damaged });
      expect(await rotate()).toMatchObject({ code: 1, output: expect.stringContaining("settings.value") });
    }
  });
});
