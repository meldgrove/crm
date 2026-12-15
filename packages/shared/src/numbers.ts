import type { Locale } from "./locales";
import type { NumberFormat } from "./preferences";

/**
 * Numbers as people type them, in their number format (staff app) or in the
 * format of the page language (public forms). Machine formats (API, CSV)
 * stay plain numbers with a decimal point.
 */

const SIGNS: Record<NumberFormat, { group: string; decimal: string }> = {
  "1,234.56": { group: ",", decimal: "." },
  "1.234,56": { group: ".", decimal: "," },
  "1 234,56": { group: " ", decimal: "," },
};

/** The number format of the public pages in a language. */
export const PUBLIC_NUMBER_FORMAT: Record<Locale, NumberFormat> = { en: "1,234.56", de: "1.234,56" };

const escaped = (sign: string) => (sign === " " ? " " : `\\${sign}`);

/**
 * Reads typed text: null when empty, NaN when it is not a number or unclear.
 * Thousands signs (the format's own, or spaces) must stand before groups of
 * three digits. The other decimal sign counts only before one or two digits
 * ("1.5" with a decimal comma), because "1.500" means 1500 to the person.
 */
export function parseNumber(text: string, format: NumberFormat): number | null {
  // Every space (also the narrow and fixed ones of copied amounts) is the same sign.
  const clean = text.trim().replace(/\s/g, " ").replace(/^−/, "-");
  if (!clean) return null;
  const { group, decimal } = SIGNS[format];
  const negative = clean.startsWith("-");
  const digits = negative ? clean.slice(1) : clean;
  if (!/\d/.test(digits)) return NaN;
  const own = escaped(decimal);
  const written = [group, " "].some((sign) =>
    new RegExp(`^(\\d+|[1-9]\\d{0,2}(${escaped(sign)}\\d{3})+)?(${own}\\d*)?$`).test(digits),
  );
  const other = /^\d*[.,]\d{1,2}$/.test(digits);
  let plain: string;
  if (written) plain = digits.replaceAll(group, "").replaceAll(" ", "").replace(decimal, ".");
  else if (other) plain = digits.replace(",", ".");
  else return NaN;
  const number = Number(negative ? `-${plain}` : plain);
  return Number.isFinite(number) ? number : NaN;
}

function write(value: number, format: NumberFormat, options: Intl.NumberFormatOptions): string {
  const { group, decimal } = SIGNS[format];
  return value
    .toLocaleString("en-US", { maximumFractionDigits: 20, ...options })
    .replace(/[.,]/g, (sign) => (sign === "." ? decimal : group));
}

/** A number as text for an input: the format's decimal sign, no thousands signs. */
export function numberText(value: number | null | undefined, format: NumberFormat): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "";
  return write(value, format, { useGrouping: false });
}

/**
 * How `parseNumber` understood the text, to show beside an input: null when
 * the text is empty, unclear, or a usual way to write that number (with or
 * without thousands signs, with or without two decimals).
 */
export function understoodNumber(text: string, format: NumberFormat): string | null {
  const value = parseNumber(text, format);
  if (value === null || Number.isNaN(value)) return null;
  const bare = text.replace(/\s/g, "").replace(/^−/, "-").replaceAll(SIGNS[format].group, "");
  const usual = [{}, { minimumFractionDigits: 2 }].map((digits) =>
    write(value, format, { useGrouping: false, ...digits }),
  );
  return usual.includes(bare) ? null : write(value, format, {});
}
