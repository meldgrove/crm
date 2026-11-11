/**
 * Reads emails the application sent to the development mail catcher
 * (compose.dev.yaml). Use unique recipient addresses per test.
 */
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://localhost:8025";

export type Mail = {
  id: string;
  subject: string;
  html: string;
  text: string;
  links: string[];
  /** Attached files (name and media type). */
  attachments: { fileName: string; contentType: string }[];
};

type Summary = { ID: string; Subject: string; To: { Address: string }[] };

export async function waitForMail(
  to: string,
  options: { subject?: RegExp; timeoutMs?: number } = {},
): Promise<Mail> {
  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  while (Date.now() < deadline) {
    const response = await fetch(
      `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=50`,
    );
    if (response.ok) {
      const { messages } = (await response.json()) as { messages: Summary[] };
      const match = messages.find((message) => !options.subject || options.subject.test(message.Subject));
      if (match) {
        const detail = (await (await fetch(`${MAILPIT}/api/v1/message/${match.ID}`)).json()) as {
          Subject: string;
          HTML: string;
          Text: string;
          Attachments?: { FileName: string; ContentType: string }[];
        };
        const links = [...detail.HTML.matchAll(/href="([^"]+)"/g)].map((found) =>
          found[1]!.replaceAll("&amp;", "&"),
        );
        const attachments = (detail.Attachments ?? []).map((file) => ({
          fileName: file.FileName,
          contentType: file.ContentType,
        }));
        return {
          id: match.ID,
          subject: detail.Subject,
          html: detail.HTML,
          text: detail.Text,
          links,
          attachments,
        };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `No email to ${to}${options.subject ? ` matching ${options.subject}` : ""} arrived in time`,
  );
}

/** A unique example.org address for one test. */
export function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}@example.org`;
}
