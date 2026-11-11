import type { Event, Registration, RegistrationList } from "@crm/shared/api/events";

/** Test data of the events module's web tests. */

export const EVENT_ID = "00000000-0000-4000-8000-0000000000e1";
const actor = { kind: "user" as const, id: null, label: "Robin Example" };

export function testEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: EVENT_ID,
    version: 3,
    access: "manage",
    owner: null,
    team: null,
    tags: [],
    customFields: {},
    createdBy: actor,
    updatedBy: actor,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    title: "Garden day",
    slug: "garden-day",
    summary: null,
    description: null,
    eventType: null,
    status: "published",
    startAt: "2027-06-12T12:00:00.000Z",
    endAt: "2027-06-12T16:00:00.000Z",
    timeZone: "Europe/Vienna",
    locale: "en",
    locationName: "Community hall",
    locationAddress: null,
    isOnline: false,
    onlineUrl: null,
    capacity: 20,
    registrationOpen: true,
    registrationDeadline: null,
    waitlistEnabled: true,
    requireConfirmation: true,
    isListed: true,
    coverImageUrl: null,
    publicUrl: "http://localhost:3000/public/events/garden-day",
    registrationState: "open",
    placesTaken: 2,
    placesLeft: 18,
    counts: { pending: 0, registered: 1, waitlisted: 0, cancelled: 1, attended: 1, no_show: 0, invited: 0 },
    sessions: [],
    registrationFields: [],
    deletedAt: null,
    ...overrides,
  };
}

export function testRegistration(
  id: string,
  name: string,
  overrides: Partial<Registration> = {},
): Registration {
  return {
    id,
    event: { id: EVENT_ID, label: "Garden day" },
    contact: {
      id: `${id.slice(0, -2)}c1`,
      label: name,
      email: `${name.split(" ")[0]!.toLowerCase()}@example.org`,
    },
    status: "registered",
    rsvp: null,
    answers: {},
    source: "public",
    locale: "en",
    unverifiedMatch: false,
    invitedAt: null,
    confirmedAt: "2027-05-01T10:00:00.000Z",
    waitlistedAt: null,
    waitlistPosition: null,
    checkedInAt: null,
    cancelledAt: null,
    registeredAt: "2027-05-01T10:00:00.000Z",
    updatedAt: "2027-05-01T10:00:00.000Z",
    ...overrides,
  };
}

export function testList(
  items: Registration[],
  counts: Partial<RegistrationList["counts"]> = {},
): RegistrationList {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 50,
    counts: {
      pending: 0,
      registered: 0,
      waitlisted: 0,
      cancelled: 0,
      attended: 0,
      no_show: 0,
      invited: 0,
      ...counts,
    },
    capacity: 20,
    placesTaken: items.length,
  };
}
