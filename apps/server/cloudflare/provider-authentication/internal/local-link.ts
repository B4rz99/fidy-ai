import { Clock, Data, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { UserId } from "../../../src/core/identity/contract";
import {
  type AuthenticationProvider,
  ProviderBrowserProof,
  ProviderLinkConflict,
  providerLinkConflictStatus,
  providerLinkPaths,
} from "../../../src/shell/provider-authentication/contract";
import { freshSessionConditions } from "../../../src/shell/web-session/operations";
import { proofPolicy } from "../../browser-login/contract";
import { invalidProvider, unavailable } from "../../browser-login/operations";
import { noAuthority } from "../../canonical-admission/operations";
import {
  type ProviderLinkSettlement,
  ReservedProviderLink,
  directoryName,
  reserveProviderLinkUrl,
  settleProviderLinkUrl,
} from "../../directory/contract";
import { boundedJsonBody } from "../../http/operations";
import { recoveryCodeDigest, sampleRecoveryCode } from "../../recovery/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { readBoundWebSessionProof } from "../../web-session/operations";

type Directory = Pick<DurableObjectNamespace, "getByName">;

type SessionProof = Readonly<{ digest: Uint8Array; binding: string }>;

type Reserved = typeof ReservedProviderLink.Type;

type Settlement = typeof ProviderLinkSettlement.Type;

class ProviderLinkWriteUnavailable extends Data.TaggedError("ProviderLinkWriteUnavailable") {}

class ProviderLinkUnauthorized extends Data.TaggedError("ProviderLinkUnauthorized") {}

class ProviderLinkStale extends Data.TaggedError("ProviderLinkStale") {}

class ProviderLinkRefused extends Data.TaggedError("ProviderLinkRefused")<{
  readonly status: (typeof ProviderLinkConflict.Type)["status"];
}> {}

class ProviderLinkInvalid extends Data.TaggedError("ProviderLinkInvalid") {}

const noStore = { "cache-control": "no-store" };

const invalidStatus = 400;

const stale = (): Response => Response.json({ status: "stale" }, { status: 403, headers: noStore });

const refused = Effect.fn(function* (status: ProviderLinkRefused["status"]) {
  return Response.json(yield* Schema.encodeEffect(ProviderLinkConflict)({ status }), {
    status: providerLinkConflictStatus,
    headers: noStore,
  });
});

const linkedProvider = (path: string): Option.Option<AuthenticationProvider> => {
  if (path === providerLinkPaths.google) return Option.some("google");

  return path === providerLinkPaths.microsoft ? Option.some("microsoft") : Option.none();
};

export const ownsProviderLinkPath = (path: string): boolean => Option.isSome(linkedProvider(path));

const LiveSession = Schema.Struct({ user_id: UserId, fresh: Schema.Literals([0, 1]) });

const liveSession = Effect.fn(function* (proof: SessionProof, now: number) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT user_id,fresh_until_ms>${now} AS fresh FROM web_sessions WHERE id=${proof.binding} AND token_digest=${proof.digest} AND revoked_at_ms IS NULL AND idle_expires_at_ms>${now} AND hard_expires_at_ms>${now} AND NOT EXISTS(SELECT 1 FROM erasure_requests)`;

  return raw === undefined
    ? Option.none<typeof LiveSession.Type>()
    : Option.some(yield* Schema.decodeUnknownEffect(LiveSession)(raw));
});

const freshSession = Effect.fn(function* (proof: SessionProof, owns: (id: string) => boolean) {
  const session = yield* liveSession(proof, yield* Clock.currentTimeMillis);

  if (Option.isNone(session) || !owns(session.value.user_id)) {
    return yield* new ProviderLinkUnauthorized();
  }

  if (session.value.fresh === 0) return yield* new ProviderLinkStale();

  return session.value.user_id;
});

const EstablishedLink = Schema.Struct({
  issuer: Schema.String,
  subject: Schema.String,
  digest: Schema.NullOr(Schema.String),
});

const establishedLink = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT c.issuer,c.subject,lower(hex(r.code_digest)) AS digest FROM provider_credentials c LEFT JOIN backup_recovery_credentials r ON r.user_id=c.user_id WHERE c.user_id=${user} LIMIT 1`;

  return yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(EstablishedLink))(raw);
});

const directoryCall = Effect.fn(function* (directory: Directory, url: string, body: unknown) {
  const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(body);

  return yield* Effect.tryPromise((signal) =>
    directory.getByName(directoryName).fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encoded,
      signal,
    })
  );
});

const settle = (directory: Directory, settlement: Settlement): Effect.Effect<void> =>
  directoryCall(directory, settleProviderLinkUrl, settlement).pipe(
    Effect.flatMap((response) =>
      response.ok ? Effect.void : Effect.fail(new ProviderLinkWriteUnavailable())
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning({
        component: "provider-link",
        operation: "settleReservation",
        decision: settlement.decision,
        outcome: "unsettled",
        cause,
      })
    )
  );

const LinkGuards = Schema.Struct({
  registered: Schema.Literals([0, 1]),
  linked: Schema.Literals([0, 1]),
});

const refusedCommit = Effect.fn(function* (proof: SessionProof, user: UserId, now: number) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT EXISTS(SELECT 1 FROM users WHERE id=${user} AND lifetime_registered=1) AS registered,(EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=${user}) OR EXISTS(SELECT 1 FROM backup_recovery_credentials WHERE user_id=${user})) AS linked`;

  const guards = yield* Schema.decodeUnknownEffect(LinkGuards)(raw);
  const session = yield* liveSession(proof, now);

  if (guards.registered === 0 || Option.isNone(session) || session.value.user_id !== user) {
    return yield* new ProviderLinkUnauthorized();
  }

  if (guards.linked === 1) return yield* new ProviderLinkRefused({ status: "linked" });

  return yield* new ProviderLinkStale();
});

const commitLink = Effect.fn(function* (
  input: Readonly<{ proof: SessionProof; user: UserId; reserved: Reserved; digest: Uint8Array }>
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const { proof, user, reserved } = input;

  const fresh = freshSessionConditions({
    session: { id: proof.binding, user_id: user },
    current: now,
  });

  const inserted = yield* sql.unsafe(
    `INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND lifetime_registered=1) AND ${fresh.sql} AND EXISTS(SELECT 1 FROM web_sessions WHERE id=? AND token_digest=?) AND NOT EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=?) AND NOT EXISTS(SELECT 1 FROM backup_recovery_credentials WHERE user_id=?) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`,
    [
      reserved.issuer,
      reserved.subject,
      user,
      reserved.contactEmail,
      now,
      user,
      ...fresh.params,
      proof.binding,
      proof.digest,
      user,
      user,
    ]
  );

  if (inserted.length !== 1) return yield* refusedCommit(proof, user, now);

  const recovery =
    yield* sql`INSERT INTO backup_recovery_credentials(user_id,code_digest,created_at_ms,revision) VALUES(${user},${input.digest},${now},1) RETURNING 1`;

  if (recovery.length !== 1) return yield* new ProviderLinkWriteUnavailable();
});

const reserve = Effect.fn(function* (
  directory: Directory,
  input: Readonly<{
    user: UserId;
    provider: AuthenticationProvider;
    browser: typeof ProviderBrowserProof.Type;
    digest: string;
  }>
) {
  const response = yield* directoryCall(directory, reserveProviderLinkUrl, {
    user: input.user,
    provider: input.provider,
    pairingId: input.browser.pairingId,
    privateVerifier: input.browser.privateVerifier,
    digest: input.digest,
  });

  if (response.status === providerLinkConflictStatus) {
    const conflict = yield* Schema.decodeUnknownEffect(ProviderLinkConflict)(
      yield* Effect.tryPromise(() => response.json())
    );

    return yield* new ProviderLinkRefused({ status: conflict.status });
  }

  if (response.status === invalidStatus) return yield* new ProviderLinkInvalid();

  if (!response.ok) return yield* new ProviderLinkWriteUnavailable();

  return yield* Schema.decodeUnknownEffect(ReservedProviderLink)(
    yield* Effect.tryPromise(() => response.json())
  );
});

const establish = Effect.fn(function* (
  directory: Directory,
  input: Readonly<{
    proof: SessionProof;
    user: UserId;
    provider: AuthenticationProvider;
    browser: typeof ProviderBrowserProof.Type;
  }>
) {
  const code = sampleRecoveryCode();
  const digest = yield* Effect.tryPromise(() => recoveryCodeDigest(code));
  const encoded = Hex.encode(digest);
  const reserved = yield* reserve(directory, { ...input, digest: encoded });
  const settlement = { user: input.user, ...reserved, digest: encoded };

  yield* commitLink({ ...input, reserved, digest }).pipe(
    withStoreCapacity("growth"),
    Effect.tapError(() =>
      Effect.gen(function* () {
        if ((yield* establishedLink(input.user)) === undefined) {
          yield* settle(directory, { ...settlement, decision: "cancelled" });
        }
      })
    )
  );

  yield* settle(directory, { ...settlement, decision: "committed" });

  return Response.json({ status: "linked", backupRecoveryCode: code }, { headers: noStore });
});

const repairEstablished = Effect.fn(function* (directory: Directory, user: UserId) {
  const existing = yield* establishedLink(user);

  if (existing === undefined) return Option.none<Response>();

  if (existing.digest !== null) {
    yield* settle(directory, {
      user,
      issuer: existing.issuer,
      subject: existing.subject,
      digest: existing.digest,
      decision: "committed",
    });
  }

  return Option.some(yield* refused("linked"));
});

export const linkLocalProvider = Effect.fn(
  function* (
    input: Readonly<{ request: Request; directory: Directory; owns: (id: string) => boolean }>
  ) {
    const provider = linkedProvider(new URL(input.request.url).pathname);
    const proof = yield* Effect.tryPromise(() => readBoundWebSessionProof(input.request));

    if (Option.isNone(proof) || Option.isNone(provider)) return noAuthority();

    const browser = yield* boundedJsonBody({
      request: input.request,
      policy: proofPolicy,
      schema: ProviderBrowserProof,
    });

    if (Option.isNone(browser)) return invalidProvider();
    const user = yield* freshSession(proof.value, input.owns);
    const repaired = yield* repairEstablished(input.directory, user);

    if (Option.isSome(repaired)) return repaired.value;

    return yield* establish(input.directory, {
      proof: proof.value,
      user,
      provider: provider.value,
      browser: browser.value,
    });
  },
  Effect.catchTags({
    ProviderLinkUnauthorized: () => Effect.succeed(noAuthority()),
    ProviderLinkStale: () => Effect.succeed(stale()),
    ProviderLinkRefused: ({ status }) => refused(status),
    ProviderLinkInvalid: () => Effect.succeed(invalidProvider()),
  }),
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(unavailable()))
);
