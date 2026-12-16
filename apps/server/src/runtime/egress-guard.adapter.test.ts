import { it } from "@effect/vitest";
import { Effect, Predicate } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import type { Miniflare, WebSocket as MiniflareWebSocket } from "miniflare";
import { createRequire } from "node:module";
import { expect } from "vitest";
import { takeLocalRuntimeEscapes } from "~/test-support/egress-guard";
import { localMiniflare } from "~/test-support/local-runtime";
import { native } from "~/test-support/user-store.test-fixture";
import { productionTopology } from "./runtime-contract";

const productionApi = `https://${productionTopology.ingress.hostname}`;

const unreachable = "https://egress-probe.invalid";

const proof = SecureRandom.uuidV4Unsafe();

const proofWorker = `export default { async fetch(request, env) {
  if (request.headers.get("upgrade") === "websocket") {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.addEventListener("message", () => server.send(env.RUNTIME_PROOF));
    return new Response(null, { status: 101, webSocket: client });
  }
  const path = new URL(request.url).pathname;
  if (path === "/egress") {
    const reply = await fetch(env.UNREACHABLE + "/worker");
    return new Response(await reply.text(), { status: reply.status });
  }
  if (path === "/leave") return Response.redirect(env.UNREACHABLE + "/redirect", 302);
  if (path === "/stay") return new Response(null, { status: 303, headers: { location: "/proof" } });
  return new Response(env.RUNTIME_PROOF);
}}`;

const messageOf = (error: unknown): string =>
  Predicate.isError(error) ? error.message : "a rejection without a message";

const refusalOf = <Value>(attempt: () => Promise<Value>): Effect.Effect<string> =>
  Effect.tryPromise({ try: attempt, catch: messageOf }).pipe(Effect.flip, Effect.orDie);

const upgrade = { headers: { upgrade: "websocket" } };

const answerOf = (socket: MiniflareWebSocket): Effect.Effect<string> =>
  Effect.callback<string>((resume) => {
    socket.addEventListener("message", (event): void => {
      resume(Effect.succeed(Predicate.isString(event.data) ? event.data : "a binary message"));
    });
    socket.send("proof?");
  });

const proofRuntime = Effect.sync(() =>
  localMiniflare({
    workers: [
      {
        config: {
          name: "egress-guard-proof",
          type: "worker",
          compatibilityDate: "2026-09-08",
          env: {
            RUNTIME_PROOF: { type: "text", value: proof },
            UNREACHABLE: { type: "text", value: unreachable },
          },
          manifest: {
            mainModule: "index.mjs",
            modules: { "index.mjs": { type: "esm", contents: proofWorker } },
          },
        },
      },
    ],
  })
);

const withProofRuntime = <Value>(
  use: (runtime: Miniflare) => Effect.Effect<Value>
): Effect.Effect<Value> =>
  Effect.acquireRelease(proofRuntime, (runtime) => native(() => runtime.dispose())).pipe(
    Effect.flatMap(use),
    Effect.scoped
  );

it.live("answers a dispatch addressed to the production API from the local Worker", () =>
  withProofRuntime((runtime) =>
    Effect.gen(function* () {
      const reply = yield* native(() => runtime.dispatchFetch(`${productionApi}/proof`));

      expect(yield* native(() => reply.text())).toBe(proof);
    })
  )
);

it.live("refuses a test-process request bound for the internet before it leaves", () =>
  Effect.gen(function* () {
    const transport: unknown = createRequire(import.meta.url)("undici");

    expect(Predicate.hasProperty(transport, "fetch") && transport.fetch === globalThis.fetch).toBe(
      true
    );
    const send = yield* FetchHttpClient.Fetch;

    expect(yield* refusalOf(() => send(`${unreachable}/process`))).toContain(
      "outside the local runtime"
    );
    expect(takeLocalRuntimeEscapes()).toEqual([`The test process addressed ${unreachable}`]);
  })
);

it.live("refuses a Worker's own request to the internet", () =>
  withProofRuntime((runtime) =>
    Effect.gen(function* () {
      const reply = yield* native(() => runtime.dispatchFetch(`${productionApi}/egress`));

      expect(reply.status).toBe(500);
      expect(yield* native(() => reply.text())).toContain("outside the local runtime");
      expect(takeLocalRuntimeEscapes()).toEqual([`A Worker under test addressed ${unreachable}`]);
    })
  )
);

it.live("follows a local redirect but refuses one that leaves the local runtime", () =>
  withProofRuntime((runtime) =>
    Effect.gen(function* () {
      const stayed = yield* native(() => runtime.dispatchFetch(`${productionApi}/stay`));

      expect(yield* native(() => stayed.text())).toBe(proof);
      expect(yield* refusalOf(() => runtime.dispatchFetch(`${productionApi}/leave`))).toContain(
        "outside the local runtime"
      );
      expect(takeLocalRuntimeEscapes()).toEqual([
        `A redirect from the local runtime addressed ${unreachable}`,
      ]);
    })
  )
);

it.live("opens a loopback WebSocket dispatch on the local Worker", () =>
  withProofRuntime((runtime) =>
    Effect.gen(function* () {
      const reply = yield* native(() => runtime.dispatchFetch("http://localhost/socket", upgrade));

      expect(reply.status).toBe(101);
      expect(reply.webSocket).not.toBeNull();

      if (reply.webSocket === null) return;
      reply.webSocket.accept();

      expect(yield* answerOf(reply.webSocket)).toBe(proof);
      reply.webSocket.close();
    })
  )
);

it.live("refuses a Miniflare WebSocket dispatch addressed to the production API", () =>
  withProofRuntime((runtime) =>
    Effect.gen(function* () {
      expect(
        yield* refusalOf(() => runtime.dispatchFetch(`${productionApi}/socket`, upgrade))
      ).toContain("outside the local runtime");
      expect(takeLocalRuntimeEscapes()).toEqual([
        `A Miniflare WebSocket dispatch addressed ${productionApi}`,
      ]);
    })
  )
);
