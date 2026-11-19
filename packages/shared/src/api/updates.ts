import { z } from "zod";

/**
 * In-app updates: the status of the Meldgrove Updater (the `updater` service
 * of compose.yaml) as the CRM passes it on to administrators. The contract
 * is https://github.com/meldgrove/updater#the-apps-update-button; change it
 * only together with the updater.
 */

export const UPDATE_CHANNELS = ["stable", "preview"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** A release (`0.2.1`), a preview (`0.2.1-preview.3`) or an image without version (`sha256:<12 hex>`). */
export const UPDATE_VERSION_PATTERN = /^(?:[0-9]+\.[0-9]+\.[0-9]+(?:-preview\.[0-9]+)?|sha256:[0-9a-f]{12})$/;

export const updateSchema = z
  .object({
    version: z.string(),
    preview: z.boolean(),
    publishedAt: z.string().nullable(),
    /** Release notes, or the compare view of a preview. */
    url: z.string().nullable(),
    /** Change titles, newest release first, at most 15. */
    notes: z.array(z.string()),
    /** All changes, when more than `notes`. */
    changes: z.number().int(),
    /** When it installs automatically; null: not automatically. */
    installsAt: z.string().nullable(),
    /** Message of an earlier failed installation of this version. */
    failed: z.string().nullable(),
  })
  .meta({ id: "Update" });
export type Update = z.infer<typeof updateSchema>;

export const updaterStatusSchema = z
  .object({
    /** Version of the updater, e.g. "0.2.0". */
    updater: z.string(),
    mode: z.enum(["host", "platform", "off"]),
    channel: z.enum(UPDATE_CHANNELS),
    /** Why administrators cannot switch the channel; null: they can. */
    channelLocked: z.string().nullable(),
    /** The installed version; null: unknown. */
    installed: z.string().nullable(),
    available: updateSchema.nullable(),
    /** A release of a newer series that needs upgrade steps (Stable only). */
    attention: updateSchema.nullable(),
    installing: z
      .object({
        version: z.string(),
        startedAt: z.string(),
        manual: z.boolean(),
        stage: z.enum(["requested", "pulling", "starting", "rolling-back", "deploying"]),
      })
      .nullable(),
    last: z
      .object({
        version: z.string(),
        result: z.enum(["installed", "failed", "rolled-back", "accepted"]),
        /** Why it failed, for administrators. */
        message: z.string().nullable(),
        finishedAt: z.string(),
      })
      .nullable(),
    checking: z.boolean(),
    /** The last successful check. */
    checkedAt: z.string().nullable(),
    /** The last check's error. */
    error: z.string().nullable(),
    /** False when the updater installs nothing (mode off). */
    automatic: z.boolean(),
    /** How long a release must be out before it installs, e.g. "3d"; null: no wait. */
    cooldown: z.string().nullable(),
    /** Automatic installs only between these times of day, e.g. "02:00-05:00". */
    window: z.string().nullable(),
    timezone: z.string(),
  })
  .meta({ id: "UpdaterStatus" });
export type UpdaterStatus = z.infer<typeof updaterStatusSchema>;

export const updatesResponseSchema = z
  .object({
    /** The running CRM; `version` is null for images built from source and in development. */
    app: z.object({ version: z.string().nullable() }),
    /** False: no updater answers at UPDATER_URL, or UPDATER_URL is empty. */
    reachable: z.boolean(),
    updater: updaterStatusSchema.nullable(),
    /** Why the updater refused or could not be reached. */
    error: z.string().nullable(),
  })
  .meta({ id: "UpdatesResponse" });
export type UpdatesResponse = z.infer<typeof updatesResponseSchema>;

export const installUpdateSchema = z.object({
  version: z.string().max(100).regex(UPDATE_VERSION_PATTERN, "Use a version such as 0.2.1"),
});
export type InstallUpdate = z.infer<typeof installUpdateSchema>;

export const updateChannelSchema = z.object({ channel: z.enum(UPDATE_CHANNELS) });
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
