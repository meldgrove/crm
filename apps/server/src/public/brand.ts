import type { DbOrTx } from "../db/client";
import { getSettings } from "../core/settings";
import type { Brand } from "./layout";

export type { Brand };

const DEFAULT_COLOR = "#2563eb";

/** Only http(s) URLs reach a public page's `src` and `href`. */
function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

/**
 * The branding of the public site from the organization settings (Admin →
 * Settings): name, colour, logo and privacy policy link, for `PublicLayout`.
 */
export async function loadBrand(db: DbOrTx): Promise<Brand> {
  const settings = await getSettings(db);
  return {
    organizationName: settings.organizationName,
    brandColor: /^#[0-9a-fA-F]{6}$/.test(settings.brandColor) ? settings.brandColor : DEFAULT_COLOR,
    logoUrl: safeUrl(settings.logoUrl),
    privacyPolicyUrl: safeUrl(settings.privacyPolicyUrl),
  };
}
