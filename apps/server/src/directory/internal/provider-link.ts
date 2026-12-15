import { Clock, Effect, Option, Schema } from "effect";
import { UserId } from "~/identity/model.pure";
import { Hex } from "effect/encoding";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  ProviderLinkReservation,
  ProviderLinkSettlement,
  ReservedProviderLink,
} from "~/directory/directory-contract";
import { proveUnbound } from "./provider";
import { withStoreCapacity } from "../../../cloudflare/runtime/sqlite/operations";
import { invalidProvider } from "~/browser-login/browser-login";
import {
  ProviderLinkConflict,
  providerLinkConflictStatus,
} from "~/provider-authentication/declarations";

const refused = Effect.fn(function* (status: (typeof ProviderLinkConflict.Type)["status"]) {
  return Response.json(yield* Schema.encodeEffect(ProviderLinkConflict)({ status }), {
    status: providerLinkConflictStatus,
    headers: { "cache-control": "no-store" },
  });
});

const settled = (): Response => new Response(null, { status: 204 });

const unsettled = (): Response => new Response(null, { status: providerLinkConflictStatus });

const VerifiedLink = Schema.Struct({
  id: Schema.String,
  issuer: Schema.String,
  subject: Schema.String,
  contact_email: Schema.NullOr(Schema.String),
});

const RouteOwner = Schema.Struct({
  user_id: UserId,
  creation_attempt: Schema.String,
  established: Schema.Literals([0, 1]),
});

type Reservation = typeof ProviderLinkReservation.Type;

type Verified = typeof VerifiedLink.Type;

const findVerifiedLink = Effect.fn(function* (input: Reservation) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT a.id,a.issuer,a.subject,a.contact_email FROM provider_attempts a JOIN browser_pairings p ON p.id=a.pairing_id WHERE a.pairing_id=${input.pairingId} AND a.provider=${input.provider} AND a.intent='link' AND a.state IN ('verified','linking') AND a.expires_at_ms>${now} AND p.user_id IS NULL`;

  if (raw === undefined) return Option.none<Verified>();

  if (Option.isNone(yield* proveUnbound(input.pairingId, input.privateVerifier))) {
    return Option.none<Verified>();
  }

  return Option.some(yield* Schema.decodeUnknownEffect(VerifiedLink)(raw));
});

const conflictingCredential = Effect.fn(function* (input: Reservation, attempt: Verified) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT user_id,creation_attempt,established FROM provider_routes WHERE issuer=${attempt.issuer} AND subject=${attempt.subject}`;

  const route = yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(RouteOwner))(raw);

  if (route !== undefined && route.user_id !== input.user) return Option.some("owned" as const);
  const pending = route === undefined ? attempt.id : route.creation_attempt;

  const [other] =
    yield* sql`SELECT 1 FROM provider_routes WHERE user_id=${input.user} AND (established=1 OR issuer<>${attempt.issuer} OR subject<>${attempt.subject}) UNION ALL SELECT 1 FROM recovery_routes WHERE user_id=${input.user} AND attempt_id NOT IN (${pending},${attempt.id}) LIMIT 1`;

  return other === undefined ? Option.none() : Option.some("linked" as const);
});

export const reserveProviderLink = Effect.fn(function* (request: Request) {
  const input = yield* Schema.decodeUnknownEffect(ProviderLinkReservation)(
    yield* Effect.tryPromise(() => request.json())
  );

  const digest = yield* Effect.fromResult(Hex.decode(input.digest));
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const attempt = yield* findVerifiedLink(input);

    if (Option.isNone(attempt)) return invalidProvider();
    const { id, issuer, subject } = attempt.value;
    const conflict = yield* conflictingCredential(input, attempt.value);

    if (Option.isSome(conflict)) return yield* refused(conflict.value);

    yield* sql`DELETE FROM recovery_routes WHERE user_id=${input.user}`;
    yield* sql`INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt) VALUES(${issuer},${subject},${input.user},${id}) ON CONFLICT(issuer,subject) DO UPDATE SET creation_attempt=excluded.creation_attempt WHERE provider_routes.user_id=excluded.user_id AND provider_routes.established=0`;
    yield* sql`INSERT INTO recovery_routes(code_digest,user_id,attempt_id,revision,generation) VALUES(${digest},${input.user},${id},1,1)`;
    yield* sql`UPDATE provider_attempts SET state='linking' WHERE id=${id}`;

    return Response.json(
      yield* Schema.encodeEffect(ReservedProviderLink)({
        issuer,
        subject,
        contactEmail: attempt.value.contact_email,
      })
    );
  }).pipe(withStoreCapacity("growth"));
});

export const settleProviderLink = Effect.fn(function* (request: Request) {
  const input = yield* Schema.decodeUnknownEffect(ProviderLinkSettlement)(
    yield* Effect.tryPromise(() => request.json())
  );

  const digest = yield* Effect.fromResult(Hex.decode(input.digest));
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const [raw] =
      yield* sql`SELECT user_id,creation_attempt,established FROM provider_routes WHERE issuer=${input.issuer} AND subject=${input.subject} AND user_id=${input.user}`;

    if (raw === undefined) {
      return input.decision === "cancelled" ? settled() : unsettled();
    }

    const route = yield* Schema.decodeUnknownEffect(RouteOwner)(raw);

    if (route.established === 1) {
      return input.decision === "committed" ? settled() : unsettled();
    }

    if (input.decision === "cancelled") {
      yield* sql`DELETE FROM recovery_routes WHERE user_id=${input.user} AND attempt_id=${route.creation_attempt}`;
      yield* sql`DELETE FROM provider_routes WHERE issuer=${input.issuer} AND subject=${input.subject} AND user_id=${input.user} AND established=0`;
      yield* sql`UPDATE provider_attempts SET state='verified' WHERE id=${route.creation_attempt} AND state='linking'`;

      return settled();
    }

    yield* sql`DELETE FROM recovery_routes WHERE user_id=${input.user}`;
    yield* sql`INSERT INTO recovery_routes(code_digest,user_id,attempt_id,revision,generation) VALUES(${digest},${input.user},${route.creation_attempt},1,1)`;
    yield* sql`UPDATE provider_routes SET established=1 WHERE issuer=${input.issuer} AND subject=${input.subject} AND user_id=${input.user}`;
    yield* sql`UPDATE provider_attempts SET state='linked',cookie_digest=zeroblob(32),nonce='' WHERE id=${route.creation_attempt} AND state='linking'`;

    return settled();
  }).pipe(withStoreCapacity("required"));
});
