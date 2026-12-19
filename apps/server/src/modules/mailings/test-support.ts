import { createServer, type Socket } from "node:net";

/**
 * Test helpers of the mailings module: a minimal SMTP server whose answers
 * to `RCPT TO` and to the message body the test decides (to exercise
 * refusals and lost answers without touching the shared Mailpit).
 */
export type FakeSmtp = {
  port: number;
  /** Recipients whose message was accepted (after DATA), also when the server never said so. */
  delivered: string[];
  senders: string[];
  /** The Message-ID of every body received, also of refused ones. */
  messageIds: string[];
  close: () => Promise<void>;
};

/** After the body: "close" the connection without an answer, accept after `delay` ms, or an SMTP reply. */
type AfterBody = "close" | { delay: number } | string;

/**
 * `reply(address)` returns an SMTP reply for RCPT TO (e.g. "550 5.1.1 Unknown
 * user"), "close" to drop the connection there, or null to accept.
 * `afterBody(address)` decides what follows the body; null accepts it.
 */
export async function fakeSmtp(
  reply: (address: string) => string | null = () => null,
  afterBody: (address: string) => AfterBody | null = () => null,
): Promise<FakeSmtp> {
  const delivered: string[] = [];
  const senders: string[] = [];
  const messageIds: string[] = [];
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
          const id = /^message-id:\s*(\S+)/i.exec(line)?.[1];
          if (id) messageIds.push(id);
          if (line === ".") {
            inData = false;
            const outcome = afterBody(recipients[0] ?? "");
            if (typeof outcome === "string" && outcome !== "close") send(outcome);
            else {
              delivered.push(...recipients);
              if (outcome === "close") socket.destroy();
              else if (outcome) setTimeout(() => send("250 2.0.0 Queued"), outcome.delay);
              else send("250 2.0.0 Queued");
            }
            recipients = [];
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") send("250 fake.example.org");
        else if (command === "MAIL") {
          senders.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
          send("250 2.1.0 OK");
        } else if (command === "RCPT") {
          const address = /<([^>]*)>/.exec(line)?.[1]?.toLowerCase() ?? "";
          const answer = reply(address);
          if (answer === "close") socket.destroy();
          else if (answer) send(answer);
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
    senders,
    messageIds,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
