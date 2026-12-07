import { proofPolicy } from "../../browser-login/contract";
import { Hex } from "effect/encoding";
import { Clock, Data, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import { webSignupDisclosure } from "../../../src/shell/consent/operations";
import { BrowserLoginPairingId } from "../../../src/core/browser-login/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { registerWebUser } from "../../onboarding/operations";
import { registerUserLifetime } from "./registration";
import {
  FrozenBrowserHandoff,
  RoutedBootstrapProof,
  bootstrapCancelUrl,
  bootstrapCompleteUrl,
  directoryName,
  handoffInspectUrl,
  reserveRecoveryUrl,
} from "../../directory/contract";
import {
  type OAuthCompletion,
  prepareOAuthCompletion,
  recordOAuthCompletion,
  rotateOAuthCompletion,
} from "./oauth-completion";
import { boundedJsonBody } from "../../http/operations";
import { digestVerifier, invalidProvider, unavailable } from "../../browser-login/operations";
import { recoveryCodeDigest, sampleRecoveryCode } from "../../recovery/operations";

const missingStatus = 404;

const accepted = (): Response =>
  Response.json({ status: "approved" }, { headers: { "cache-control": "no-store" } });

type Handoff = typeof FrozenBrowserHandoff.Type;

const importHandoff = Effect.fn(function* (handoff: Handoff) {
  const sql = yield* SqliteClient;

  const evidence = yield* Schema.encodeEffect(Schema.fromJsonString(FrozenBrowserHandoff))({
    ...handoff,
    established: 0,
  });

  yield* sql`INSERT INTO browser_handoffs(id,pairing_id,user_id,ordinal,verifier_digest,expires_at_ms,wrong_attempts,last_poll_ms,minimum_poll_seconds,outcome,state,evidence_json) VALUES(${handoff.id},${handoff.pairing_id},${handoff.user_id},${handoff.ordinal},${handoff.verifier_digest},${handoff.pairing_expires_at_ms},${handoff.wrong_attempts},${handoff.last_poll_ms},${handoff.minimum_poll_seconds},'pending','pending_approval',${evidence}) ON CONFLICT(id) DO NOTHING`;
});

const checkHandoff = Effect.fn(function* (handoff: Handoff, digest: string, now: number) {
  const sql = yield* SqliteClient;

  const evidence = yield* Schema.encodeEffect(Schema.fromJsonString(FrozenBrowserHandoff))({
    ...handoff,
    established: 0,
  });

  const [raw] =
    yield* sql`SELECT outcome,verifier_digest=${digest} AS matches FROM browser_handoffs WHERE id=${handoff.id} AND pairing_id=${handoff.pairing_id} AND user_id=${handoff.user_id} AND ordinal=${handoff.ordinal} AND evidence_json=${evidence} AND expires_at_ms>${now} AND wrong_attempts<5 AND outcome<>'cancelled' AND NOT EXISTS(SELECT 1 FROM erasure_requests)`;

  if (raw === undefined || handoff.expires_at_ms <= now) return "invalid" as const;

  if (raw.matches !== 1) {
    yield* sql`UPDATE browser_handoffs SET wrong_attempts=wrong_attempts+1 WHERE id=${handoff.id} AND wrong_attempts<5`;

    return "invalid" as const;
  }

  return raw.outcome === "committed" ? ("committed" as const) : ("pending" as const);
});

class BootstrapCommitUnavailable extends Data.TaggedError("BootstrapCommitUnavailable") {}

class SignupRecoveryCommitted extends Data.TaggedError("SignupRecoveryCommitted") {}

class SignupRecoveryInvalid extends Data.TaggedError("SignupRecoveryInvalid") {}

class SignupRecoveryUnavailable extends Data.TaggedError("SignupRecoveryUnavailable") {}

const requireCreated = (
  outcome: "created" | "refused"
): Effect.Effect<void, BootstrapCommitUnavailable> =>
  outcome === "created" ? Effect.void : Effect.fail(new BootstrapCommitUnavailable());

const requireWrite = (
  rows: ReadonlyArray<unknown>
): Effect.Effect<void, BootstrapCommitUnavailable> =>
  rows.length === 1 ? Effect.void : Effect.fail(new BootstrapCommitUnavailable());

type Recovery = Readonly<{
  code: ReturnType<typeof sampleRecoveryCode>;
  recoveryDigest: Uint8Array;
  generation: number;
}>;

type Environment = Readonly<{
  DIRECTORY: Pick<DurableObjectNamespace, "getByName">;
  MAINTENANCE: Pick<DurableObjectNamespace, "getByName">;
}>;

type EstablishableHandoff = Handoff & Readonly<{ disclosure: string; accepted_at_ms: number }>;

const unestablishedFirstAttempt = (handoff: Handoff): boolean =>
  handoff.creation_attempt === handoff.id && handoff.established === 0;

const establishable = (
  handoff: Handoff,
  intent: "signup" | "oauth"
): handoff is EstablishableHandoff =>
  unestablishedFirstAttempt(handoff) &&
  handoff.intent === intent &&
  handoff.disclosure !== null &&
  handoff.accepted_at_ms !== null;

const establishUser = Effect.fn(function* (
  handoff: Handoff,
  now: number,
  recovery: Option.Option<Recovery>
) {
  const sql = yield* SqliteClient;

  if (Option.isSome(recovery)) {
    const exact =
      yield* sql`SELECT 1 FROM browser_handoffs WHERE id=${handoff.id} AND recovery_generation=${recovery.value.generation} AND recovery_generation>0`;

    if (exact.length !== 1) return false;
  }

  if (!establishable(handoff, Option.isSome(recovery) ? "signup" : "oauth")) return false;

  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    handoff.disclosure
  );

  if (disclosure.revision !== webSignupDisclosure().revision) return false;
  yield* requireCreated(yield* registerWebUser(handoff.user_id, now));
  yield* requireWrite(
    yield* sql`INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) VALUES(${handoff.issuer},${handoff.subject},${handoff.user_id},${handoff.contact_email},${now}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${handoff.id},${handoff.user_id},'processing_grant',${handoff.accepted_at_ms},${handoff.disclosure},${"web:" + handoff.id},${"web:" + handoff.id},${handoff.accepted_at_ms}) RETURNING 1`
  );

  if (Option.isSome(recovery)) {
    yield* requireWrite(
      yield* sql`INSERT INTO backup_recovery_credentials(user_id,code_digest,created_at_ms,revision) VALUES(${handoff.user_id},${recovery.value.recoveryDigest},${now},1) RETURNING 1`
    );
  }

  return true;
});

type OAuthCompletionOption = Option.Option<OAuthCompletion>;

type CompletionBody = Readonly<
  | { status: "connected"; connectionId: string; callback: string }
  | { status: "created"; backupRecoveryCode: string }
  | { status: "approved" }
>;

const completionResult = (
  created: boolean,
  recovery: Recovery,
  oauth: OAuthCompletionOption
): CompletionBody => {
  if (Option.isSome(oauth)) {
    return {
      status: "connected",
      connectionId: oauth.value.connectionId,
      callback: oauth.value.callback,
    };
  }

  return created
    ? { status: "created", backupRecoveryCode: recovery.code }
    : { status: "approved" };
};

type OwnerApproval = Readonly<{
  handoff: Handoff;
  now: number;
  recovery: Recovery;
  oauth: OAuthCompletionOption;
}>;

const establishOwner = Effect.fn(function* ({
  handoff,
  now,
  recovery,
  create,
}: Readonly<{
  handoff: Handoff;
  now: number;
  recovery: Recovery;
  create: boolean;
}>) {
  const sql = yield* SqliteClient;

  if (create) {
    return handoff.intent === "oauth"
      ? yield* establishUser(handoff, now, Option.none())
      : yield* establishUser(handoff, now, Option.some(recovery));
  }

  const [owner] =
    yield* sql`SELECT 1 FROM provider_credentials c JOIN users u ON u.id=c.user_id WHERE c.user_id=${handoff.user_id} AND c.issuer=${handoff.issuer} AND c.subject=${handoff.subject} AND u.lifetime_registered=1`;

  return owner !== undefined;
});

const approveOwner = Effect.fn(function* ({ handoff, now, recovery, oauth }: OwnerApproval) {
  const sql = yield* SqliteClient;

  if (handoff.intent === "oauth" && Option.isNone(oauth)) return invalidProvider();

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [user] = yield* sql`SELECT id FROM users`;

      const established = yield* establishOwner({
        handoff,
        now,
        recovery,
        create: user === undefined,
      });

      if (!established) return invalidProvider();

      if (Option.isSome(oauth)) yield* recordOAuthCompletion(handoff, oauth.value, now);

      yield* sql`UPDATE browser_handoffs SET state='invalidated' WHERE ordinal<${handoff.ordinal} AND state='ready'`;
      yield* requireWrite(
        yield* sql`UPDATE browser_handoffs SET outcome='committed',state='ready' WHERE id=${handoff.id} RETURNING 1`
      );

      return Response.json(completionResult(user === undefined, recovery, oauth), {
        headers: { "cache-control": "no-store" },
      });
    })
  );
});

type Activation = Readonly<{
  handoff: Handoff;
  digest: string;
  recovery: Recovery;
  oauth: OAuthCompletionOption;
}>;

const activate = Effect.fn(function* ({ handoff, digest, recovery, oauth }: Activation) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const proof = yield* checkHandoff(handoff, digest, now);

  if (proof === "invalid") return invalidProvider();

  if (proof === "committed") return accepted();

  const [later] =
    yield* sql`SELECT 1 FROM browser_handoffs WHERE state='ready' AND wrong_attempts<5 AND expires_at_ms>${now} AND ordinal>${handoff.ordinal} LIMIT 1`;

  if (later !== undefined) return invalidProvider();

  return yield* approveOwner({ handoff, now, recovery, oauth });
});

const signupRecoveryRequired = (handoff: Handoff): boolean =>
  unestablishedFirstAttempt(handoff) && handoff.intent === "signup";

const reserveSignupRecovery = Effect.fn(function* ({
  handoff,
  digest,
  env,
  recoveryDigest,
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
  recoveryDigest: Uint8Array;
}>) {
  const sql = yield* SqliteClient;

  if (!signupRecoveryRequired(handoff)) return 0;

  const [candidate] =
    yield* sql`UPDATE browser_handoffs SET recovery_generation=recovery_generation+1 WHERE id=${handoff.id} AND outcome='pending' RETURNING recovery_generation`;

  if (candidate === undefined) {
    const result = yield* checkHandoff(handoff, digest, yield* Clock.currentTimeMillis);

    if (result === "committed") return yield* new SignupRecoveryCommitted();

    return yield* new SignupRecoveryInvalid();
  }

  const generation = yield* Schema.decodeUnknownEffect(Schema.Int)(candidate.recovery_generation);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    attempt: handoff.id,
    user: handoff.user_id,
    digest: Hex.encode(recoveryDigest),
    generation,
  });

  const registration = yield* Effect.tryPromise((signal) =>
    env.DIRECTORY.getByName(directoryName).fetch(reserveRecoveryUrl, {
      method: "POST",
      body,
      signal,
    })
  );

  if (!registration.ok) return yield* new SignupRecoveryUnavailable();

  return generation;
});

const freshSignup = (handoff: Handoff): boolean => unestablishedFirstAttempt(handoff);

const reserveAndActivate = Effect.fn(function* ({
  handoff,
  digest,
  env,
  input,
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
  input: typeof RoutedBootstrapProof.Type;
}>) {
  if (freshSignup(handoff)) {
    yield* registerUserLifetime(env.MAINTENANCE, handoff.user_id);
  }

  const code = sampleRecoveryCode();
  const recoveryDigest = yield* Effect.tryPromise(() => recoveryCodeDigest(code));
  const generation = yield* reserveSignupRecovery({ handoff, digest, env, recoveryDigest });

  const recovery = { code, recoveryDigest, generation };

  if (handoff.intent !== "oauth") {
    return yield* activate({ handoff, digest, recovery, oauth: Option.none() }).pipe(
      withStoreCapacity("growth")
    );
  }

  const prepared = yield* prepareOAuthCompletion(handoff, input);

  return yield* activate({ handoff, digest, recovery, oauth: Option.some(prepared) }).pipe(
    withStoreCapacity("growth")
  );
});

const cancelHandoff = Effect.fn(function* (handoff: Handoff) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    yield* importHandoff(handoff);
    yield* sql`UPDATE browser_handoffs SET outcome='cancelled',state='invalidated' WHERE id=${handoff.id} AND outcome<>'committed' RETURNING id`;

    const [record] =
      yield* sql`SELECT outcome FROM browser_handoffs WHERE id=${handoff.id} AND user_id=${handoff.user_id}`;

    const outcome = yield* Schema.decodeUnknownEffect(Schema.Literals(["cancelled", "committed"]))(
      record?.outcome
    );

    return Response.json({ outcome });
  }).pipe(withStoreCapacity("required"));
});

const completeVerified = Effect.fn(function* (
  input: typeof RoutedBootstrapProof.Type,
  handoff: Handoff,
  { request, env }: Readonly<{ request: Request; env: Environment }>
) {
  const digest = yield* digestVerifier(input.privateVerifier);

  const proofState = yield* Effect.gen(function* () {
    const sql = yield* SqliteClient;

    if (
      (yield* sql`SELECT 1 FROM erasure_requests WHERE user_id=${handoff.user_id}`).length !== 0
    ) {
      return "invalid" as const;
    }

    yield* importHandoff(handoff);

    return yield* checkHandoff(handoff, digest, yield* Clock.currentTimeMillis);
  }).pipe(withStoreCapacity("required"));

  if (proofState === "invalid") return invalidProvider();

  if (request.url !== bootstrapCompleteUrl) {
    return Response.json({ status: "verified" }, { headers: { "cache-control": "no-store" } });
  }

  if (proofState === "committed") {
    if (handoff.intent === "oauth") {
      const prepared = yield* prepareOAuthCompletion(handoff, input);

      yield* rotateOAuthCompletion(handoff, prepared, yield* Clock.currentTimeMillis).pipe(
        withStoreCapacity("required")
      );

      return Response.json(
        {
          status: "connected",
          connectionId: prepared.connectionId,
          callback: prepared.callback,
        },
        { headers: { "cache-control": "no-store" } }
      );
    }

    return accepted();
  }

  return yield* reserveAndActivate({ handoff, digest, env, input });
});

const failedLookup = (status: number): Response =>
  status === missingStatus ? invalidProvider() : unavailable();

export const completeLocalBootstrap = Effect.fn(function* (
  request: Request,
  env: Environment,
  owns: (user: string) => boolean
) {
  const cancel = request.url === bootstrapCancelUrl;

  const proof = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: cancel
      ? Schema.Struct({ pairingId: BrowserLoginPairingId, id: Schema.String })
      : RoutedBootstrapProof,
  });

  if (Option.isNone(proof)) return invalidProvider();
  const input = proof.value;

  const lookup = yield* Effect.tryPromise((signal) =>
    env.DIRECTORY.getByName(directoryName).fetch(handoffInspectUrl, {
      method: "POST",
      body: input.id,
      signal,
    })
  );

  if (!lookup.ok) return failedLookup(lookup.status);

  const handoff = yield* Schema.decodeUnknownEffect(FrozenBrowserHandoff)(
    yield* Effect.tryPromise(() => lookup.json())
  );

  if (!owns(handoff.user_id) || handoff.pairing_id !== input.pairingId) return invalidProvider();

  if (cancel) return yield* cancelHandoff(handoff);

  if (!Schema.is(RoutedBootstrapProof)(input)) return invalidProvider();

  return yield* completeVerified(input, handoff, { request, env }).pipe(
    Effect.catchTags({
      InvalidOAuthCompletion: () => Effect.succeed(invalidProvider()),
      SignupRecoveryCommitted: () => Effect.succeed(accepted()),
      SignupRecoveryInvalid: () => Effect.succeed(invalidProvider()),
      SignupRecoveryUnavailable: () => Effect.succeed(unavailable()),
    })
  );
});
