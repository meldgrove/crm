import { z } from "zod";
import { LOCALES } from "@crm/shared/locales";
import { parseKeys } from "./core/envelope";

/**
 * Application settings from the environment. Read them only through
 * `config()`; blank values count as unset. Document every variable in
 * docs/configuration.md.
 */
const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());
const withDefault = <T extends z.ZodType>(schema: T, fallback: z.input<T>) =>
  z.preprocess(blankToUndefined, schema.default(fallback as never));
const flag = (fallback: boolean) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() !== ""
        ? ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())
        : undefined,
    z.boolean().default(fallback),
  );

const EXAMPLE_SECRET = "change-me-to-a-long-random-value";

// Exact DNS origins only. Check the original spelling too, as z.url() trims input.
function bundledOrigin(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return (
    !!url &&
    url.protocol === "https:" &&
    !url.port &&
    url.origin === value &&
    z.regexes.domain.test(url.hostname) &&
    !url.hostname.endsWith(".localhost")
  );
}

const schema = z
  .object({
    NODE_ENV: withDefault(z.enum(["development", "test", "production"]), "development"),
    /** Which part of the application this process runs. */
    APP_ROLE: withDefault(z.enum(["all", "web", "worker", "migrate"]), "all"),
    PORT: withDefault(z.coerce.number().int().min(1).max(65535), 3000),
    HOST: withDefault(z.string(), "0.0.0.0"),
    /** The public URL of the staff application, e.g. https://crm.example.org */
    APP_URL: withDefault(z.url(), "http://localhost:3000"),
    /** The one registered Hub installation. Unset disables personal grants. */
    HUB_ORIGIN: optional(
      z
        .url({ protocol: /^https$/ })
        .refine(
          (value) => new URL(value).origin === value,
          "Use the exact HTTPS origin without a trailing slash, credentials, path, query or fragment",
        ),
    ),
    /** Optional separate URL for public form pages. Defaults to APP_URL. */
    PUBLIC_URL: optional(z.url()),
    APP_NAME: withDefault(z.string().min(1).max(100), "Meldgrove CRM"),
    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_SIZE: withDefault(z.coerce.number().int().min(1).max(200), 10),
    /** Signs sessions, tokens and links. At least 32 characters. */
    AUTH_SECRET: z.string().min(32),
    /** Encrypts stored credentials (SMTP/IMAP passwords, webhook URLs and secrets). 32 bytes, base64; several separated by commas: the first encrypts, all decrypt. */
    ENCRYPTION_KEY: z.string().min(1),
    LOG_LEVEL: withDefault(z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]), "info"),
    DEFAULT_LOCALE: withDefault(z.enum(LOCALES), "en"),
    DEFAULT_TIME_ZONE: withDefault(z.string(), "UTC"),
    /**
     * Reverse proxies in front of the app that append to X-Forwarded-For:
     * `true` (one), a number of hops, or `false`/0 (use the socket address).
     */
    TRUST_PROXY: z.preprocess((value) => {
      if (typeof value !== "string" || value.trim() === "") return undefined;
      const text = value.trim().toLowerCase();
      if (["true", "yes", "on"].includes(text)) return 1;
      if (["false", "no", "off"].includes(text)) return 0;
      return text;
    }, z.coerce.number().int().min(0).max(10).default(0)),
    WORKER_CONCURRENCY: withDefault(z.coerce.number().int().min(1).max(50), 5),
    /** Apply database migrations when the web or worker process starts (single-container setups). */
    RUN_MIGRATIONS: flag(false),
    /** The worker touches this file every 30 seconds, for container health checks. */
    WORKER_HEARTBEAT_FILE: optional(z.string()),
    BACKUP_MAX_AGE_HOURS: optional(z.coerce.number().int().min(1).max(8760)),
    /** Directory with the built web app. */
    WEB_DIST_DIR: optional(z.string()),
    MIGRATIONS_DIR: optional(z.string()),
    /** Legacy setup only. A token never unlocks a new staff installation. */
    SETUP_TOKEN: optional(z.string().min(16)),
    /** Provider credentials. The active staff policy separately pins its issuer and client. */
    IAM_ORIGIN: optional(z.url()),
    IAM_ZITADEL_TOKEN: optional(z.string().regex(/^[a-f0-9]{64}$/)),
    IAM_BUNDLED: withDefault(z.enum(["0", "1"]), "0").transform((value) => value === "1"),
    IAM_NATIVE: withDefault(z.enum(["0", "1"]), "0").transform((v) => v === "1"),
    OIDC_ISSUER: optional(z.url()),
    OIDC_CLIENT_ID: optional(z.string()),
    OIDC_CLIENT_SECRET: optional(z.string()),
    OIDC_PROVIDER_NAME: withDefault(z.string(), "Single sign-on"),
    OIDC_SCOPES: withDefault(z.string(), "openid email profile"),
    /** Only applies to the legacy credential phase during migration. */
    DISABLE_PASSWORD_LOGIN: flag(false),
    /**
     * Work of the public forms' security check: the largest number the browser
     * may have to try (half on average). The default takes well under a second
     * on a current phone.
     */
    PUBLIC_CAPTCHA_DIFFICULTY: withDefault(z.coerce.number().int().min(1000).max(50_000_000), 250_000),
    /** Requests per minute per API key on /api/v1; 0 turns the limit off. */
    API_RATE_LIMIT_PER_MINUTE: withDefault(z.coerce.number().int().min(0).max(1_000_000), 600),
    /** Allow plain-http webhook URLs (always allowed when NODE_ENV is development). */
    WEBHOOK_ALLOW_HTTP: flag(false),
    /** Allow webhook deliveries to private, loopback and link-local addresses. */
    WEBHOOK_ALLOW_PRIVATE_NETWORKS: flag(false),
    /** Delete audit entries older than this many days (daily). Unset keeps every entry. */
    AUDIT_LOG_RETENTION_DAYS: optional(z.coerce.number().int().min(1).max(36_500)),
    /** Version of a release image, set by the release workflow; unset in images built from source. */
    APP_VERSION: optional(z.string().max(100)),
    /**
     * The API of the Meldgrove Updater (the `updater` service of compose.yaml)
     * for the update button. Unlike other variables, an empty value is not
     * "unset": it switches the button off. compose.yaml passes the default
     * for an empty value, so this applies only outside Compose.
     */
    UPDATER_URL: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().replace(/\/+$/, "") : value),
      z.union([z.literal(""), z.url({ protocol: /^https?$/ })]).default("http://updater:8080"),
    ),
    /**
     * The update service's API token, the same value as its API_TOKEN
     * (compose.yaml passes it to both). Sent as `Authorization: Bearer`.
     * Unset: no token, and the update service takes requests from anything
     * on its network.
     */
    UPDATER_TOKEN: optional(
      z
        .string()
        .regex(/^[\x21-\x7e]+$/, "Only visible ASCII characters, without spaces (openssl rand -hex 32)"),
    ),
    /** Error reports to Sentry or a compatible service; off when unset. */
    SENTRY_DSN: optional(z.url()),
    /** Environment name in error reports. Defaults to NODE_ENV. */
    SENTRY_ENVIRONMENT: optional(z.string().max(64)),
    /** Release (version) in error reports, for example the Git commit. Defaults to `crm@<APP_VERSION>`. */
    SENTRY_RELEASE: optional(z.string().max(200)),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && value.AUTH_SECRET === EXAMPLE_SECRET) {
      ctx.addIssue({ code: "custom", path: ["AUTH_SECRET"], message: "Replace the example value" });
    }
    try {
      parseKeys(value.ENCRYPTION_KEY);
    } catch {
      ctx.addIssue({ code: "custom", path: ["ENCRYPTION_KEY"], message: "Must be 32 bytes, base64-encoded" });
    }
    if (value.IAM_BUNDLED) {
      const fields = ["APP_URL", "OIDC_ISSUER", "IAM_ORIGIN"] as const;
      if (
        !value.IAM_NATIVE ||
        !value.IAM_ZITADEL_TOKEN ||
        value.IAM_ZITADEL_TOKEN === value.OIDC_CLIENT_SECRET ||
        fields.some((key) => value[key] !== process.env[key] || !bundledOrigin(value[key])) ||
        new Set(fields.map((key) => value[key])).size !== fields.length
      )
        ctx.addIssue({
          code: "custom",
          path: ["IAM_BUNDLED"],
          message:
            "Set IAM_NATIVE=1, a dedicated IAM_ZITADEL_TOKEN and three distinct HTTPS origins for APP_URL, OIDC_ISSUER and IAM_ORIGIN",
        });
    } else if (value.IAM_ZITADEL_TOKEN || value.IAM_ORIGIN) {
      const port = URL.parse(value.OIDC_ISSUER ?? "")?.port;
      const suffix = port ? ":" + port : "";
      if (
        !value.IAM_NATIVE ||
        !value.IAM_ZITADEL_TOKEN ||
        value.IAM_ZITADEL_TOKEN === value.OIDC_CLIENT_SECRET ||
        value.OIDC_ISSUER !== "https://login.localhost" + suffix ||
        value.APP_URL !== "https://crm.localhost" + suffix ||
        value.IAM_ORIGIN !== "https://iam.localhost" + suffix
      )
        ctx.addIssue({
          code: "custom",
          path: ["IAM_ZITADEL_TOKEN"],
          message: "Only for the isolated IAM pilot",
        });
    }
    if (value.HUB_ORIGIN || value.OIDC_ISSUER) {
      const url = URL.parse(value.APP_URL);
      const local =
        value.NODE_ENV !== "production" &&
        url?.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (!url || (!local && url.protocol !== "https:") || value.APP_URL.replace(/\/$/, "") !== url.origin) {
        ctx.addIssue({
          code: "custom",
          path: ["APP_URL"],
          message: "Hub or OIDC connections require an HTTPS CRM origin without a path",
        });
      }
    }
    if (
      value.IAM_NATIVE &&
      (!value.OIDC_ISSUER || URL.parse(value.OIDC_ISSUER)?.origin !== value.OIDC_ISSUER)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["OIDC_ISSUER"],
        message: "Native IAM requires an exact login origin without a trailing slash",
      });
    }
    if (value.OIDC_ISSUER && URL.canParse(value.OIDC_ISSUER)) {
      const url = new URL(value.OIDC_ISSUER);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !(
          url.protocol === "https:" ||
          (url.protocol === "http:" &&
            value.NODE_ENV !== "production" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["OIDC_ISSUER"],
          message: "Use an HTTPS issuer without credentials, query or fragment",
        });
      }
      if (!value.IAM_NATIVE && !value.OIDC_SCOPES.split(/\s+/).includes("openid"))
        ctx.addIssue({ code: "custom", path: ["OIDC_SCOPES"], message: "Include the openid scope" });
    }
    const oidc = [value.OIDC_ISSUER, value.OIDC_CLIENT_ID, value.OIDC_CLIENT_SECRET];
    if (oidc.some(Boolean) && !oidc.every(Boolean)) {
      ctx.addIssue({
        code: "custom",
        path: ["OIDC_ISSUER"],
        message: "Set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together",
      });
    }
  });

export type Config = z.infer<typeof schema> & {
  publicUrl: string;
  oidcEnabled: boolean;
};

let cached: Config | undefined;

export function config(): Config {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const value = parsed.data;
  cached = {
    ...value,
    APP_URL: value.APP_URL.replace(/\/+$/, ""),
    publicUrl: (value.PUBLIC_URL ?? value.APP_URL).replace(/\/+$/, ""),
    DISABLE_PASSWORD_LOGIN: value.IAM_NATIVE || value.DISABLE_PASSWORD_LOGIN,
    OIDC_SCOPES: value.IAM_ZITADEL_TOKEN
      ? "openid profile email"
      : value.IAM_NATIVE
        ? "openid profile email groups"
        : value.OIDC_SCOPES,
    oidcEnabled: Boolean(value.OIDC_ISSUER),
  };
  return cached;
}

/** Tests only: forget the cached configuration after changing process.env. */
export function resetConfigForTests() {
  cached = undefined;
}
