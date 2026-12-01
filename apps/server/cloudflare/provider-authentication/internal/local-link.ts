import { Clock, Data, Effect, Option, Result, Schema } from "effect";
import { Hex } from "effect/encoding";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { UserId } from "../../../src/core/identity/contract";
import {
  type AuthenticationProvider,
  ProviderBrowserProof,
  providerLinkPaths,
} from "../../../src/shell/provider-authentication/contract";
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

const noStore = { "cache-control": "no-store" };

const conflictStatus = 409;

const invalidStatus = 400;

const stale = (): Response => Response.json({ status: "stale" }, { status: 403, headers: noStore });

const alreadyLinked = (): Response =>
  Response.json({ status: "linked" }, { status: conflictStatus, headers: noStore });

const isResponse = Schema.is(Schema.instanceOf(Response));

const linkedProvider = (path: string): Option.Option<AuthenticationProvider> => {
  if (path === providerLinkPaths.google) return Option.some("google");

  return path === providerLinkPaths.microsoft ? Option.some("microsoft") : Option.none();
};

export const ownsProviderLinkPath = (path: string): boolean => Option.isSome(linkedProvider(path));

const freshSession = Effect.fn(function* (proof: SessionProof, owns: (id: string) => boolean) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT user_id,fresh_until_ms FROM web_sessions WHERE id=${proof.binding} AND token_digest=${proof.digest} AND revoked_at_ms IS NULL AND idle_expires_at_ms>${now} AND hard_expires_at_ms>${now} AND NOT EXISTS(SELECT 1 FROM erasure_requests)`;

  if (raw === undefined) return noAuthority();

  const session = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ user_id: UserId, fresh_until_ms: Schema.Int })
  )(raw);

  if (!owns(session.user_id)) return noAuthority();

  return session.fresh_until_ms > now ? session.user_id : stale();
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
    Effect.tapCause(Effect.logDebug),
    Effect.ignore
  );

const commitLink = Effect.fn(function* (
  input: Readonly<{ proof: SessionProof; user: UserId; reserved: Reserved; digest: Uint8Array }>
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const { proof, user, reserved } = input;

  const inserted =
    yield* sql`INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) SELECT ${reserved.issuer},${reserved.subject},${user},${reserved.contactEmail},${now} WHERE EXISTS(SELECT 1 FROM users WHERE id=${user} AND lifetime_registered=1) AND EXISTS(SELECT 1 FROM web_sessions WHERE id=${proof.binding} AND user_id=${user} AND token_digest=${proof.digest} AND revoked_at_ms IS NULL AND fresh_until_ms>${now} AND idle_expires_at_ms>${now} AND hard_expires_at_ms>${now}) AND NOT EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=${user}) AND NOT EXISTS(SELECT 1 FROM backup_recovery_credentials WHERE user_id=${user}) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`;

  if (inserted.length !== 1) return false;

  const recovery =
    yield* sql`INSERT INTO backup_recovery_credentials(user_id,code_digest,created_at_ms,revision) VALUES(${user},${input.digest},${now},1) RETURNING 1`;

  if (recovery.length !== 1) return yield* new ProviderLinkWriteUnavailable();

  return true;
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

  if (response.status === conflictStatus) return response;

  if (!response.ok) return response.status === invalidStatus ? invalidProvider() : unavailable();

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

  if (isResponse(reserved)) return reserved;
  const settlement = { user: input.user, ...reserved, digest: encoded };

  const committed = yield* commitLink({ ...input, reserved, digest }).pipe(
    withStoreCapacity("growth"),
    Effect.tapCause(Effect.logDebug),
    Effect.result
  );

  if (Result.isSuccess(committed) && committed.success) {
    yield* settle(directory, { ...settlement, decision: "committed" });

    return Response.json({ status: "linked", backupRecoveryCode: code }, { headers: noStore });
  }

  const existing = yield* establishedLink(input.user);

  if (existing === undefined) yield* settle(directory, { ...settlement, decision: "cancelled" });

  return Result.isSuccess(committed) ? alreadyLinked() : unavailable();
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

    if (isResponse(user)) return user;
    const existing = yield* establishedLink(user);

    if (existing !== undefined) {
      if (existing.digest !== null) {
        yield* settle(input.directory, {
          user,
          issuer: existing.issuer,
          subject: existing.subject,
          digest: existing.digest,
          decision: "committed",
        });
      }

      return alreadyLinked();
    }

    return yield* establish(input.directory, {
      proof: proof.value,
      user,
      provider: provider.value,
      browser: browser.value,
    });
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(unavailable()))
);
