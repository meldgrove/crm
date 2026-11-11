import { createServer, type Socket } from "node:net";
import { getDb } from "../../db/client";
import { eventRegistrations, events } from "../../db/schema";

/**
 * Test helpers of the mailings module: a minimal SMTP server whose answers
 * to `RCPT TO` the test decides (to exercise permanent and temporary
 * refusals without touching the shared Mailpit), and event fixtures.
 */
export type FakeSmtp = {
  port: number;
  /** Recipients whose message was accepted (after DATA). */
  delivered: string[];
  close: () => Promise<void>;
};

/** `reply(address)` returns an SMTP reply for RCPT TO (e.g. "550 5.1.1 Unknown user"), or null to accept. */
export async function fakeSmtp(reply: (address: string) => string | null = () => null): Promise<FakeSmtp> {
  const delivered: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    let inData = false;
    let recipients: string[] = [];
    const send = (line: string) => socket.write(`${line}\r\n`);
    send("220 fake.example.org ESMTP ready");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            delivered.push(...recipients);
            recipients = [];
            send("250 2.0.0 Queued");
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") send("250 fake.example.org");
        else if (command === "MAIL") send("250 2.1.0 OK");
        else if (command === "RCPT") {
          const address = /<([^>]*)>/.exec(line)?.[1]?.toLowerCase() ?? "";
          const answer = reply(address);
          if (answer) send(answer);
          else {
            recipients.push(address);
            send("250 2.1.5 OK");
          }
        } else if (command === "DATA") {
          inData = true;
          send("354 End data with <CR><LF>.<CR><LF>");
        } else if (command === "RSET") {
          recipients = [];
          send("250 2.0.0 OK");
        } else if (command === "NOOP") send("250 2.0.0 OK");
        else if (command === "QUIT") {
          send("221 2.0.0 Bye");
          socket.end();
        } else send("502 5.5.2 Command not recognized");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    delivered,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** An event with registrations of the given contacts (status per contact). */
export async function insertEventWithRegistrations(
  registrations: { contactId: string; status: (typeof eventRegistrations.$inferInsert)["status"] }[],
  values: Partial<typeof events.$inferInsert> = {},
) {
  const [event] = await getDb()
    .insert(events)
    .values({
      title: "Spring gala",
      slug: `gala-${Math.random().toString(36).slice(2, 10)}`,
      startAt: new Date(Date.now() + 7 * 86_400_000),
      timeZone: "UTC",
      ...values,
    })
    .returning();
  if (registrations.length > 0) {
    await getDb()
      .insert(eventRegistrations)
      .values(registrations.map((registration) => ({ eventId: event!.id, ...registration })));
  }
  return event!;
}
