import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../../http/env";

/** Public form pages other websites may show in an iframe. Everything else stays unframeable. */
export const EMBEDDABLE_PATHS = "/public/forms/*";

/** `policy` with its `frame-ancestors` directive set to `value` (added when missing). */
export function withFrameAncestors(policy: string, value: string): string {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive && !/^frame-ancestors(\s|$)/i.test(directive));
  return [...directives, `frame-ancestors ${value}`].join("; ");
}

/**
 * Lets any website frame the public form pages (`<iframe src=".../public/forms/<slug>?embed=1">`):
 * `frame-ancestors *` instead of `'none'`, no X-Frame-Options, and a
 * cross-origin resource policy. Register it before `secureHeaders`, so it
 * adjusts the headers after they were set.
 */
export const allowFormEmbedding: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const headers = c.res.headers;
  headers.delete("X-Frame-Options");
  const policy = headers.get("Content-Security-Policy");
  if (policy) headers.set("Content-Security-Policy", withFrameAncestors(policy, "*"));
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
};
