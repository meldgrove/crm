import http from "node:http";
import type { AddressInfo } from "node:net";

/** Tests only: a local HTTP endpoint that records webhook deliveries. */
export type ReceivedRequest = {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};
export type Reply = { status: number; body?: string };

export async function startReceiver(respond: (request: ReceivedRequest) => Reply = () => ({ status: 200 })) {
  const requests: ReceivedRequest[] = [];
  const receiver = {
    url: "",
    port: 0,
    requests,
    respond,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const received = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(received);
      const reply = receiver.respond(received);
      res.writeHead(reply.status, { "content-type": "text/plain" });
      res.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  receiver.port = (server.address() as AddressInfo).port;
  receiver.url = `http://127.0.0.1:${receiver.port}/hooks/crm`;
  return receiver;
}
