import * as Data from "effect/Data";
import type { ProxyReport } from "./egress-proxy-report";

const forbidden = 403;

const refusal = "Refused: tests reach only the local runtime (#2635).";

const destinationOf = (requestLine: string): string => {
  const [method = "", target = ""] = requestLine.split(" ");

  if (method === "CONNECT") return target;

  return URL.canParse(target) ? new URL(target).origin : target;
};

const { Escape, Flushed, Listening } = Data.taggedEnum<typeof ProxyReport.Type>();

const listener = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    data: (socket, data): void => {
      const [requestLine = ""] = new TextDecoder().decode(data).split("\r\n", 1);
      postMessage(Escape({ destination: destinationOf(requestLine) }));
      socket.end(
        `HTTP/1.1 ${forbidden} Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${refusal.length}\r\nConnection: close\r\n\r\n${refusal}`
      );
    },
  },
});

addEventListener("message", (): void => {
  postMessage(Flushed());
});

postMessage(Listening({ port: listener.port }));
