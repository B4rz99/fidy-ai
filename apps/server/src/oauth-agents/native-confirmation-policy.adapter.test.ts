import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import { nativeGrant, protocolFor } from "~/test-support/native-grant.test-fixture";
import { native } from "~/test-support/user-store.test-fixture";
import type { Miniflare } from "miniflare";
import { oauthResource } from "./declarations";

const headlessProtocolFor =
  (runtime: Miniflare) =>
  (
    bearer: string,
    method: string,
    input?: Readonly<{ name: string; args: unknown }>
  ): Effect.Effect<Awaited<ReturnType<Miniflare["dispatchFetch"]>>> => {
    const headers: Array<[string, string]> = [
      ["cf-connecting-ip", "192.0.2.75"],
      ["authorization", "Bearer " + bearer],
      ["content-type", "application/json"],
      ["accept", "application/json, text/event-stream"],
      ["mcp-protocol-version", "2026-07-28"],
      ["mcp-method", method],
    ];

    if (input !== undefined) headers.push(["mcp-name", input.name]);

    return native(() =>
      runtime.dispatchFetch(oauthResource, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            name: input?.name,
            arguments: input?.args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      })
    );
  };

const money = { amount: "42", currency: "COP" };

const createdTransaction = Effect.fnUntraced(function* (
  protocol: ReturnType<typeof protocolFor>,
  bearer: string
) {
  const created = yield* protocol(bearer, "tools/call", {
    name: "transactions.createTransaction",
    args: {
      payload: {
        money,
        direction: "outflow",
        occurredAt: "2023-10-01T00:00:00.000Z",
      },
    },
  });

  const body = yield* native(() => created.json());
  expect(body).toMatchObject({ result: { isError: false } });

  return (yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      result: Schema.Struct({
        structuredContent: Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
      }),
    })
  )(body)).result.structuredContent.data.id;
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "runs Corrections and batches without confirmed operations directly, binding a batch that contains a deletion",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrant;
        const protocol = protocolFor(runtime);
        const id = yield* createdTransaction(protocol, credential.access_token);

        const corrected = yield* protocol(credential.access_token, "tools/call", {
          name: "transactions.updateTransaction",
          args: {
            params: { id },
            payload: { expectedRevision: 0, changes: { notes: "almuerzo" } },
          },
        });

        const correctionText = yield* native(() => corrected.text());
        expect(
          yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(correctionText)
        ).toMatchObject({ result: { isError: false } });
        expect(correctionText).not.toContain("requestState");

        const batch = (
          calls: ReadonlyArray<unknown>,
          continuation?: string
        ): Effect.Effect<Awaited<ReturnType<Miniflare["dispatchFetch"]>>> =>
          protocol(credential.access_token, "tools/call", {
            name: "operations.executeAtomicBatch",
            args: { payload: { calls } },
            continuation,
          });

        const plain = yield* batch([
          {
            callId: "10000000-0000-4000-8000-0000000000a1",
            operation: "transactions.createTransaction",
            input: {
              payload: { money, direction: "outflow", occurredAt: "2023-10-02T00:00:00.000Z" },
            },
          },
          {
            callId: "10000000-0000-4000-8000-0000000000a2",
            operation: "transactions.createTransaction",
            input: {
              payload: { money, direction: "outflow", occurredAt: "2023-10-03T00:00:00.000Z" },
            },
          },
        ]);

        const plainText = yield* native(() => plain.text());
        expect(
          yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(plainText)
        ).toMatchObject({ result: { isError: false } });
        expect(plainText).not.toContain("requestState");

        const sensitive = yield* batch([
          {
            callId: "10000000-0000-4000-8000-0000000000a3",
            operation: "transactions.createTransaction",
            input: {
              payload: { money, direction: "outflow", occurredAt: "2023-10-04T00:00:00.000Z" },
            },
          },
          {
            callId: "10000000-0000-4000-8000-0000000000a4",
            operation: "transactions.deleteTransaction",
            input: { params: { id } },
          },
        ]);

        const form = Schema.Struct({
          result: Schema.Struct({
            requestState: Schema.String,
            inputRequests: Schema.Struct({
              review: Schema.Struct({ params: Schema.Struct({ message: Schema.String }) }),
            }),
          }),
        });

        const review = yield* Schema.decodeUnknownEffect(form)(
          yield* native(() => sensitive.json())
        );

        expect(review.result.inputRequests.review.params.message.length).toBeGreaterThan(0);

        const confirmed = yield* batch(
          [
            {
              callId: "10000000-0000-4000-8000-0000000000a3",
              operation: "transactions.createTransaction",
              input: {
                payload: { money, direction: "outflow", occurredAt: "2023-10-04T00:00:00.000Z" },
              },
            },
            {
              callId: "10000000-0000-4000-8000-0000000000a4",
              operation: "transactions.deleteTransaction",
              input: { params: { id } },
            },
          ],
          review.result.requestState
        );

        expect(yield* native(() => confirmed.json())).toMatchObject({ result: { isError: false } });

        const inspection = yield* protocol(credential.access_token, "tools/call", {
          name: "transactions.getTransaction",
          args: { params: { id } },
        });

        expect(yield* native(() => inspection.json())).toMatchObject({ result: { isError: true } });
      })
  );

  test.effect(
    "runs a Correction but refuses a deletion with the web destination on a host without native confirmation",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrant;
        const protocol = headlessProtocolFor(runtime);
        const id = yield* createdTransaction(protocol, credential.access_token);

        const corrected = yield* protocol(credential.access_token, "tools/call", {
          name: "transactions.updateTransaction",
          args: {
            params: { id },
            payload: { expectedRevision: 0, changes: { notes: "corrección" } },
          },
        });

        expect(yield* native(() => corrected.json())).toMatchObject({ result: { isError: false } });

        const deleted = yield* protocol(credential.access_token, "tools/call", {
          name: "transactions.deleteTransaction",
          args: { params: { id } },
        });

        const refusal = yield* native(() => deleted.text());
        expect(refusal).toContain('"isError":true');
        expect(refusal).toContain("https://app.fidyapp.com");

        const batched = yield* protocol(credential.access_token, "tools/call", {
          name: "operations.executeAtomicBatch",
          args: {
            payload: {
              calls: [
                {
                  callId: "10000000-0000-4000-8000-0000000000b1",
                  operation: "transactions.deleteTransaction",
                  input: { params: { id } },
                },
              ],
            },
          },
        });

        const batchRefusal = yield* native(() => batched.text());
        expect(batchRefusal).toContain('"isError":true');
        expect(batchRefusal).toContain("https://app.fidyapp.com");
      })
  );
});
