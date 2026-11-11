import type { Pipeline, StageInput } from "@crm/shared/api/deals";
import { getDb } from "../../db/client";
import { contacts, organizations, settings, webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { asc } from "drizzle-orm";
import { contextFor, createUser, signIn } from "../../test/helpers";
import type { UserPrincipal } from "../../auth/principal";
import { createPipeline } from "./pipelines";

/** Fixtures of the deals integration tests. */

export const PASSWORD = "long-enough-password";

export async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

export const DEFAULT_STAGES: StageInput[] = [
  { name: "Research", probability: 10, color: "blue" },
  { name: "Proposal", probability: 50, color: "amber" },
  { name: "Won", kind: "won", probability: 100, color: "green" },
  { name: "Lost", kind: "lost", probability: 0, color: "red" },
];

export type PipelineFixture = Pipeline & { stage: (name: string) => string };

/** A pipeline created by an administrator (stages: Research, Proposal, Won, Lost). */
export async function pipelineFixture(
  name = "Major gifts",
  stages: StageInput[] = DEFAULT_STAGES,
  admin?: UserPrincipal,
): Promise<PipelineFixture> {
  const owner = admin ?? (await createUser({ role: "admin" }));
  const pipeline = await createPipeline(contextFor(owner), { name, stages });
  return {
    ...pipeline,
    stage: (stageName) => {
      const stage = pipeline.stages.find((candidate) => candidate.name === stageName);
      if (!stage) throw new Error(`No stage ${stageName}`);
      return stage.id;
    },
  };
}

export async function organizationFixture(name: string, ownerId: string | null = null) {
  const [row] = await getDb().insert(organizations).values({ name, ownerId }).returning();
  return row!;
}

export async function contactFixture(firstName: string, ownerId: string | null = null) {
  const [row] = await getDb()
    .insert(contacts)
    .values({ firstName, lastName: "Example", email: `${firstName.toLowerCase()}@example.org`, ownerId })
    .returning();
  return row!;
}

export async function setSetting(key: string, value: unknown) {
  await getDb()
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}

export async function subscribeAll() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

export async function deliveredTopics() {
  const rows = await getDb()
    .select({ topic: webhookDeliveries.topic, payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .orderBy(asc(webhookDeliveries.createdAt));
  return rows.map((row) => ({ topic: row.topic, payload: row.payload as { data: Record<string, unknown> } }));
}
