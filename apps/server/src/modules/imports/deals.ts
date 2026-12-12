import { REPEAT_PROBLEMS } from "@crm/shared/api/imports";
import { asc } from "drizzle-orm";
import { dealCreateSchema, type DealCreate } from "@crm/shared/api/deals";
import { pipelineStages, pipelines } from "../../db/schema";
import { createDeal } from "../deals/service";
import { splitValues, type FieldErrors, type ImportAdapter } from "./adapter";
import { nameKey } from "./formats";

type Pipeline = { id: string; name: string; isActive: boolean };
type Stage = { id: string; pipelineId: string; name: string };
type Pipelines = { pipelines: Pipeline[]; stages: Stage[] };

/**
 * Deals. Pipeline and stage are found by name: an empty pipeline means the
 * first active pipeline, an empty stage its first stage. On updates,
 * blank cells keep the existing placement. Only source IDs identify deals.
 */
export const dealAdapter: ImportAdapter<DealCreate, Pipelines> = {
  type: "deal",
  duplicates: null,
  requiredGroups: [],
  schema: dealCreateSchema,

  formatOf(field) {
    if (field.key === "pipelineId") return "pipeline_name";
    if (field.key === "stageId") return "stage_name";
    // Named sources use contactExternalIds instead of the internal ID field.
    if (field.key === "contactIds") return null;
    return undefined;
  },

  async prepare(db) {
    const rows = await db
      .select({ id: pipelines.id, name: pipelines.name, isActive: pipelines.isActive })
      .from(pipelines)
      .orderBy(asc(pipelines.displayOrder), asc(pipelines.name), asc(pipelines.id));
    const stages = await db
      .select({ id: pipelineStages.id, pipelineId: pipelineStages.pipelineId, name: pipelineStages.name })
      .from(pipelineStages)
      .orderBy(asc(pipelineStages.displayOrder), asc(pipelineStages.createdAt), asc(pipelineStages.id));
    return { pipelines: rows, stages };
  },

  toInput(values, state, current) {
    const { core, customFields } = splitValues(values);
    const { pipelineId: pipelineName, stageId: stageName, currency, ...rest } = core;
    const errors: FieldErrors = {};
    let pipeline: Pipeline | undefined;
    if (typeof pipelineName === "string") {
      const matches = state.pipelines.filter((item) => nameKey(item.name) === nameKey(pipelineName));
      if (matches.length > 1) errors.pipelineId = [`Several pipelines are named ${pipelineName}`];
      else if (matches.length === 0) errors.pipelineId = [`No pipeline is named ${pipelineName}`];
      else pipeline = matches[0];
    } else if (current) {
      pipeline = state.pipelines.find((item) => item.id === current.pipelineId);
    } else {
      pipeline = state.pipelines.find((item) => item.isActive);
      if (!pipeline) errors.pipelineId = ["Create a pipeline before importing deals"];
    }
    let stage: Stage | undefined;
    if (pipeline) {
      const stages = state.stages.filter((item) => item.pipelineId === pipeline.id);
      if (typeof stageName === "string") {
        const matches = stages.filter((item) => nameKey(item.name) === nameKey(stageName));
        if (matches.length > 1)
          errors.stageId = [`Several stages of ${pipeline.name} are named ${stageName}`];
        else if (matches.length === 0) errors.stageId = [`${pipeline.name} has no stage named ${stageName}`];
        else stage = matches[0];
      } else if (current) {
        if (pipeline.id !== current.pipelineId) errors.stageId = [REPEAT_PROBLEMS.missingStage];
      } else {
        stage = stages[0];
        if (!stage) errors.stageId = [`${pipeline.name} has no stages`];
      }
    }
    if (Object.keys(errors).length > 0) return { ok: false, errors };
    return {
      ok: true,
      input: {
        ...rest,
        ...(pipelineName || !current ? { pipelineId: pipeline!.id } : {}),
        ...(stage ? { stageId: stage.id } : {}),
        ...(typeof currency === "string" ? { currency: currency.toUpperCase() } : {}),
        ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      },
    };
  },

  keys() {
    return [];
  },

  async findExisting() {
    return null;
  },

  async create(ctx, input) {
    return (await createDeal(ctx, input)).id;
  },
};
