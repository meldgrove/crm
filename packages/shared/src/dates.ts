import { z } from "zod";

/**
 * Calendar days that people enter. Date fields of browsers turn a two-digit
 * year ("31.12.26") into the year 26, so a year before 1000 is refused.
 */
export const YEAR_MESSAGE = "Enter the year with four digits";

/** Whether a date or time in ISO format has a year of four digits (the text sorts like the date). */
export const hasFullYear = (iso: string) => iso >= "1000";

/** YYYY-MM-DD in requests. Answers use `z.iso.date()`: stored values may be older than this rule. */
export const calendarDaySchema = z.iso.date().refine(hasFullYear, { message: YEAR_MESSAGE });
