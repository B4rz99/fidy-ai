import type { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Context, Effect, Layer, Option } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { StoreCapacity } from "../../../../cloudflare/runtime/sqlite/contract";
import { HttpClient } from "effect/http";
import { DkimKeyLookup, GmailForwardingHttp } from "~/shell/outbound-http/operations";
import type { OpenAiEnvironment } from "../../../../cloudflare/ai/contract";
import { canonicalAdmissionUnavailable } from "../../../../cloudflare/canonical-admission/operations";
import { OutboundHttpLive } from "../../../../cloudflare/outbound-http/runtime";
import type { LocalIngestionEnvironment } from "~/ingestion/ingestion-contract";
import { admitEmail } from "./arrival";
import { arrivalUrl, workUrl } from "./hops";
import { processEmail } from "./work";

type EmailStoreScope = Readonly<{
  request: Request;
  env: LocalIngestionEnvironment & OpenAiEnvironment;
  owns: (user: string) => boolean;
  storage: DurableObjectStorage;
}>;

const arrival = Effect.fn(function* (scope: EmailStoreScope) {
  const clients = yield* Layer.build(OutboundHttpLive);
  const client = Context.get(clients, HttpClient.HttpClient);

  const [lookup, gmail] = yield* Effect.all([DkimKeyLookup.make, GmailForwardingHttp.make]).pipe(
    Effect.provideService(HttpClient.HttpClient, client)
  );

  return yield* admitEmail(scope).pipe(
    Effect.provideService(DkimKeyLookup, lookup),
    Effect.provideService(GmailForwardingHttp, gmail),
    Effect.provideService(HttpClient.HttpClient, client)
  );
}, Effect.scoped);

const answered = <Failure, Requirements>(
  work: Effect.Effect<Response, Failure, Requirements>
): Effect.Effect<Response, never, Requirements> =>
  work.pipe(
    Effect.tapCause(Effect.logDebug),
    Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
  );

export const serveEmailCapture = (
  scope: EmailStoreScope
): Option.Option<Effect.Effect<Response, never, SqlClient | SqliteClient | StoreCapacity>> => {
  switch (scope.request.url) {
    case arrivalUrl:
      return Option.some(answered(arrival(scope)));
    case workUrl:
      return Option.some(answered(processEmail(scope)));
    default:
      return Option.none();
  }
};
