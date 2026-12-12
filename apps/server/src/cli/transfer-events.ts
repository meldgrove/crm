import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client";
import { migrationsFolder } from "../db/migrate";
import { conflict } from "../http/errors";
import { UsageError, type CliIo } from "./io";
import { json } from "./settings";

const usage = "cli transfer-events inventory | export | verify < receipt.json";
const receipt = z.object({
  version: z.literal(1),
  activated: z.literal(true),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  counts: z.record(z.string(), z.int().nonnegative()),
});

async function readReceipt(io: CliIo) {
  const input = await io.readStdin();
  try {
    return receipt.parse(JSON.parse(input));
  } catch {
    throw new UsageError("Expected the Event import receipt on stdin.", usage);
  }
}

// One definition of the snapshot for inventory, export, verification and the
// upgrade guard. Only the read-only temporary view runs in this command.
async function exportView() {
  const dir = migrationsFolder();
  const file = (await readdir(dir)).find((name) => name.endsWith("_retire_events.sql"));
  if (!file) throw conflict("The event transfer migration is missing.");
  const [view] = (await readFile(join(dir, file), "utf8")).split("--> statement-breakpoint");
  if (!view?.includes("CREATE TEMP VIEW event_transfer AS")) throw conflict("Invalid transfer migration.");
  return sql.raw(view);
}

export async function transferEvents(args: string[], io: CliIo, db = getDb()): Promise<number> {
  const [command] = args;
  if (args.length !== 1 || !command || !["inventory", "export", "verify"].includes(command))
    throw new UsageError("Choose one transfer command.", usage);
  const proof = command === "verify" ? await readReceipt(io) : null;
  const view = await exportView();
  const output = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('crm.migrations'))`);
    const status = await tx.execute<{ active: boolean }>(
      sql`SELECT to_regclass('public.events') IS NOT NULL AS active`,
    );
    if (!status.rows[0]?.active) throw conflict("There are no legacy event tables on this database.");
    await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
    await tx.execute(view);
    const { rows } = await tx.execute<{
      digest: string;
      counts: Record<string, number>;
      data: string | null;
    }>(sql`
      SELECT encode(sha256(convert_to(manifest::text || chr(10), 'UTF8')), 'hex') AS digest,
        (SELECT jsonb_object_agg(key, jsonb_array_length(value)) FROM jsonb_each(manifest)
         WHERE jsonb_typeof(value) = 'array') AS counts,
        CASE WHEN ${command === "export"} THEN manifest::text || chr(10) END AS data
      FROM event_transfer`);
    await tx.execute(sql`DROP VIEW event_transfer`);
    const { digest, counts, data } = rows[0]!;
    if (data) return data;
    if (!proof) return json({ counts });
    if (proof.sha256 !== digest || Object.entries(counts).some(([key, total]) => proof.counts[key] !== total))
      throw conflict("Receipt does not match the current CRM data. Reconcile a fresh export.");
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS public.crm_event_import_receipt
      (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), digest bytea NOT NULL)`);
    await tx.execute(sql`INSERT INTO public.crm_event_import_receipt (digest) VALUES (decode(${digest}, 'hex'))
      ON CONFLICT (singleton) DO UPDATE SET digest = excluded.digest`);
    return json({ verified: true, counts });
  });
  io.out(output);
  return 0;
}
