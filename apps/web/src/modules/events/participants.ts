import type { Answers, Details, Field, Person } from "@crm/shared/api/events";
import { saveFile } from "@/lib/api";

export function matches(person: Person, query: string) {
  return person.name.toLowerCase().includes(query) || !!person.email?.toLowerCase().includes(query);
}

export function answerText(field: Field, answers: Answers, yes = "Yes") {
  const value = answers[field.id];
  if (Array.isArray(value)) return value.join(", ");
  if (field.type === "checkbox" && value === "yes") return yes;
  return value ?? "";
}

// Quote every cell. Spreadsheet readers may evaluate formulas even in quoted cells.
function cell(value: string) {
  const prefix = /^[\t\r\n]|^\s*[=+@\-＝＋＠－]/u.test(value) ? "'" : "";
  return '"' + prefix + value.replaceAll('"', '""') + '"';
}

export function participantCsv({ event, sessions, people }: Details) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const rows = [
    [
      "Event",
      "Session",
      "Starts (UTC)",
      "Ends (UTC)",
      "Location",
      "Name",
      "Email",
      "Status",
      ...event.fields.map((field) => "Answer · " + field.label),
    ],
    ...people.map((person) => {
      const session = byId.get(person.occurrence_id)!;
      return [
        event.title,
        session.title,
        session.starts,
        session.ends,
        session.location,
        person.name,
        person.email ?? "",
        person.state,
        ...event.fields.map((field) => answerText(field, person.answers)),
      ];
    }),
  ];
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function downloadParticipants(data: Details) {
  const blob = new Blob([participantCsv(data)], { type: "text/csv;charset=utf-8" });
  saveFile(blob, "participants-" + data.event.id + ".csv");
}
