import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect, Schema } from "effect";
import deliveryWorker from "~/workers/email-worker";
import { answerEntries, recordEntry } from "~/test-support/fixture-ledger.test-fixture";
import { StatementWork } from "./ingestion-contract";
import type { ForwardedEmailMessage, NativeEmailEnvironment } from "./ingestion-contract";

const rejectedStatus = 422,
  acceptedStatus = 204;

export class PrivateEmailFixture extends WorkerEntrypoint<NativeEmailEnvironment> {
  override fetch(request: Request): Promise<Response> {
    const env = this.env;

    return Effect.runPromise(
      Effect.gen(function* () {
        const bytes = new Uint8Array(yield* Effect.tryPromise(() => request.arrayBuffer()));
        const refusals: string[] = [];

        const raw = new ReadableStream<Uint8Array>({
          start(controller): void {
            controller.enqueue(bytes);
            controller.close();
          },
        });

        const message: ForwardedEmailMessage = {
          from: "sender@example.com",
          to: request.headers.get("fidy-fixture-to") ?? "",
          rawSize: bytes.byteLength,
          raw,
          setReject: (reason) => {
            refusals.push(reason);
          },
        };

        yield* Effect.tryPromise(() => deliveryWorker.email(message, env));

        return new Response(null, {
          status: refusals.length > 0 ? rejectedStatus : acceptedStatus,
        });
      })
    );
  }
}

export { FixtureLedger } from "~/test-support/fixture-ledger.test-fixture";

type DeadLetterEnvironment = Readonly<{
  QUEUE_DIAGNOSTICS: R2Bucket;
  LEDGER: DurableObjectNamespace;
}>;

const deadLetterLedger = (id: string): string => "dead-lettered:" + id;

export default {
  fetch(request: Request, env: DeadLetterEnvironment): Promise<Response> {
    const url = new URL(request.url);
    url.searchParams.set("atLeast", "1");

    return answerEntries(env.LEDGER, {
      name: deadLetterLedger(url.searchParams.get("dead-lettered") ?? ""),
      url,
    })
      .then((response) => response.arrayBuffer())
      .then(() => new Response(null, { status: acceptedStatus }));
  },
  queue(batch: MessageBatch<unknown>, env: DeadLetterEnvironment): Promise<void> {
    return Effect.runPromise(
      Effect.forEach(
        batch.messages,
        (message) =>
          Effect.gen(function* () {
            const work = yield* Schema.decodeUnknownEffect(StatementWork)(message.body);
            yield* Effect.tryPromise(() =>
              env.QUEUE_DIAGNOSTICS.put(work.submissionId, "dead-lettered")
            );
            yield* Effect.tryPromise(() =>
              recordEntry(env.LEDGER, {
                name: deadLetterLedger(work.submissionId),
                value: work.submissionId,
              })
            );
            message.ack();
          }),
        { discard: true }
      )
    );
  },
};
