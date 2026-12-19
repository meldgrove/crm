import type { Answers, Field, Session } from "@crm/shared/api/events";
import type { EventT } from "./messages";

export function localTime(iso: string) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function instant(t: EventT, value: string, original?: string) {
  // Retain seconds and the original offset across a repeated daylight-saving hour.
  if (original && value === localTime(original)) return original;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime()) || localTime(d.toISOString()) !== value) throw new Error(t("validTime"));
  return d.toISOString();
}

export function sessionDraft(session?: Session) {
  return {
    key: session?.id ?? crypto.randomUUID(),
    original: session,
    title: session?.title ?? "",
    capacity: String(session?.capacity ?? 30),
    starts: session ? localTime(session.starts) : "",
    ends: session ? localTime(session.ends) : "",
    location: session?.location ?? "",
    meetingUrl: session?.meetingUrl ?? "",
  };
}
export type SessionDraft = ReturnType<typeof sessionDraft>;

export function prepareSession(t: EventT, session: SessionDraft, index: number) {
  const { title, original, location } = session;
  const starts = instant(t, session.starts, original?.starts);
  const ends = instant(t, session.ends, original?.ends);
  if (Date.parse(ends) <= Date.parse(starts)) throw new Error(t("endAfter", { n: index + 1 }));
  const meetingUrl = session.meetingUrl.trim();
  if (meetingUrl) {
    const url = URL.canParse(meetingUrl) && new URL(meetingUrl);
    if (!url || !/^https:\/\//i.test(meetingUrl) || /[\s\\]/.test(meetingUrl) || url.username || url.password)
      throw new Error(t("validMeeting", { n: index + 1 }));
  }
  return { id: original?.id, title, capacity: Number(session.capacity), starts, ends, location, meetingUrl };
}

export function needsOptions(type: Field["type"]) {
  return type === "single" || type === "multiple";
}

export function prepareFields(t: EventT, fields: Field[]) {
  return fields.map(({ options, ...field }, index) => {
    const label = field.label.trim();
    if (!label) throw new Error(t("labelNeeded", { n: index + 1 }));
    if (!needsOptions(field.type)) return { ...field, label };
    const choices = (options ?? []).map((s) => s.trim()).filter(Boolean);
    if (
      choices.length < 2 ||
      choices.length > 30 ||
      choices.some((s) => s.length > 120) ||
      new Set(choices.map((s) => s.toLowerCase())).size !== choices.length
    )
      throw new Error(t("choiceLimit", { n: index + 1 }));
    return { ...field, label, options: choices };
  });
}

export function readAnswers(t: EventT, fields: Field[], form: FormData) {
  const answers: Answers = {};
  for (const field of fields) {
    const values = form
      .getAll(field.id)
      .map((value) => String(value).trim())
      .filter(Boolean);
    if (!values.length) {
      if (field.required) throw new Error(t("answerMissing", { label: field.label }));
    } else {
      answers[field.id] = field.type === "multiple" ? values : values[0]!;
    }
  }
  return answers;
}
