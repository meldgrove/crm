import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Calls the REST API with the signed-in session of a page, for test data the journey
 * under test doesn't create itself. State-changing requests need the app's origin.
 */
export async function api<T = unknown>(
  page: Page,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  data?: unknown,
): Promise<T> {
  return apiWith<T>(page.request, method, path, data);
}

export async function apiWith<T = unknown>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  data?: unknown,
): Promise<T> {
  const response = await request.fetch(`/api/v1${path}`, {
    method,
    data,
    headers: { origin: baseOrigin() },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export function baseOrigin(): string {
  return new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;
}

/** A short unique suffix for names and slugs. */
export function unique(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
}

export type Contact = { id: string; firstName: string | null; lastName: string | null; email: string | null };

export function createContact(
  page: Page,
  data: { firstName: string; lastName: string; email: string | null; [key: string]: unknown },
): Promise<Contact> {
  return api<Contact>(page, "POST", "/contacts", data);
}

export type EventRecord = { id: string; slug: string; title: string; publicUrl: string; version: number };

/** A published event next year (in Amsterdam time) with one required choice question. */
export async function createPublishedEvent(
  page: Page,
  options: {
    title: string;
    capacity?: number | null;
    waitlistEnabled?: boolean;
    requireConfirmation?: boolean;
    locale?: "en" | "de";
  },
): Promise<EventRecord> {
  const event = await api<EventRecord>(page, "POST", "/events", {
    title: options.title,
    startAt: "2027-06-12T08:00:00Z",
    endAt: "2027-06-12T15:00:00Z",
    timeZone: "Europe/Amsterdam",
    locationName: "Community hall",
    capacity: options.capacity ?? null,
    waitlistEnabled: options.waitlistEnabled ?? true,
    requireConfirmation: options.requireConfirmation ?? true,
    locale: options.locale ?? "en",
  });
  await api(page, "POST", `/events/${event.id}/registration-fields`, {
    label: "Which workshop?",
    key: "workshop",
    type: "select",
    isRequired: true,
    options: [
      { value: "gardening", label: "Gardening" },
      { value: "cooking", label: "Cooking" },
    ],
  });
  await api(page, "POST", `/events/${event.id}/publish`, {});
  return event;
}

/** The wall-clock time in a zone as a datetime-local value, `minutes` from now. */
export function wallTime(timeZone: string, minutes = 0): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(Date.now() + minutes * 60_000));
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function createStaticSegment(page: Page, name: string, contactIds: string[]) {
  return api<{ id: string; name: string }>(page, "POST", "/segments", { name, type: "static", contactIds });
}
