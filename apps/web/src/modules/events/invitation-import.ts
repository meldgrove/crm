import type { EventT } from "./messages";
const maxBytes = 512 * 1024;

// An email column may be surrounded by quoted names, commas and line breaks.
export function csvEmails(t: EventT, source: string): string[] {
  const invalid = t("badCSV");
  const content = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const addresses: string[] = [];
  let delimiter = "";
  let column = 0;
  let width = 0;
  let cursor = 0;
  while (cursor < content.length) {
    const row: string[] = [];
    for (;;) {
      let value = "";
      if (content[cursor] === '"') {
        cursor++;
        for (;;) {
          const quote = content.indexOf('"', cursor);
          if (quote === -1) throw new Error(invalid);
          value += content.slice(cursor, quote);
          cursor = quote + 1;
          if (content[cursor] !== '"') break;
          value += '"';
          cursor++;
        }
      } else {
        const start = cursor;
        while (
          cursor < content.length &&
          content[cursor] !== "\n" &&
          (delimiter ? content[cursor] !== delimiter : !",;\t".includes(content[cursor]!))
        ) {
          if (content[cursor] === '"') throw new Error(invalid);
          cursor++;
        }
        value = content.slice(start, cursor);
      }
      row.push(value.trim());
      const separator = content[cursor++];
      if (!separator || separator === "\n") break;
      if (!delimiter && ",;\t".includes(separator)) delimiter = separator;
      if (separator !== delimiter) throw new Error(invalid);
    }
    if (!row.some(Boolean)) continue;
    if (!width) {
      width = row.length;
      const headers = row.flatMap((name, i) => (/^e-?mail( address)?$/i.test(name) ? [i] : []));
      if (headers.length === 1) {
        column = headers[0]!;
        continue;
      }
      if (width > 1) throw new Error(t("csvEmail"));
    }
    if (width !== row.length) throw new Error(invalid);
    addresses.push(row[column]!);
    if (addresses.length > 500) throw new Error(t("maxEntries"));
  }
  return addresses;
}

export async function readAddresses(t: EventT, text: string, file?: File) {
  if ((file?.size ?? 0) + new Blob([text]).size > maxBytes) throw new Error(t("maxBytes"));
  const emails = text.split(/[\s,;]+/).filter(Boolean);
  if (file) emails.push(...csvEmails(t, await file.text()));
  if (!emails.length) throw new Error(t("noEmails"));
  if (emails.length > 500) throw new Error(t("maxEntries"));
  if (emails.some((entry) => entry.length > 512) || new Blob([JSON.stringify(emails)]).size > maxBytes - 100)
    throw new Error(t("longEntry"));
  return emails;
}
