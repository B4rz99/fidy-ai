import { proofPolicy } from "../../browser-login/contract";
import { Hex } from "effect/encoding";
import { Clock, Data, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import { webSignupDisclosure } from "../../../src/shell/consent/operations";
import { BrowserLoginPairingId } from "../../../src/core/browser-login/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import type { StoreAlarm } from "../../runtime/sqlite/contract";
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
import { ApprovalUnavailable, ApproverRefused } from "../../oauth-agents/contract";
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

  if (Option.isSome(recovery) && recovery.value.generation !== 0) {
    const exact =
      yield* sql`SELECT 1 FROM browser_handoffs WHERE id=${handoff.id} AND recovery_generation=${recovery.value.generation} AND lower(hex(recovery_digest))=${Hex.encode(recovery.value.recoveryDigest)}`;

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

type CompletionBody = Readonly<
  | { status: "created"; backupRecoveryCode: string }
  | { status: "disclosed"; backupRecoveryCode: string }
  | { status: "approved" }
>;

const completionResult = (created: boolean, recovery: Recovery): CompletionBody => {
  if (created) return { status: "created", backupRecoveryCode: recovery.code };

  return recovery.generation === 0
    ? { status: "approved" }
    : { status: "disclosed", backupRecoveryCode: recovery.code };
};

type OwnerApproval = Readonly<{
  handoff: Handoff;
  now: number;
  recovery: Recovery;
}>;

const proveHandoffOwner = Effect.fnUntraced(function* (handoff: Handoff) {
  const sql = yield* SqliteClient;

  const [owner] =
    yield* sql`SELECT 1 FROM provider_credentials c JOIN users u ON u.id=c.user_id WHERE c.user_id=${handoff.user_id} AND c.issuer=${handoff.issuer} AND c.subject=${handoff.subject} AND u.lifetime_registered=1`;

  return owner !== undefined;
});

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
  if (create) return yield* establishUser(handoff, now, Option.some(recovery));

  if (!(yield* proveHandoffOwner(handoff))) return false;

  if (recovery.generation === 0) return true;

  const sql = yield* SqliteClient;

  const exact =
    yield* sql`SELECT 1 FROM browser_handoffs WHERE id=${handoff.id} AND recovery_generation=${recovery.generation} AND lower(hex(recovery_digest))=${Hex.encode(recovery.recoveryDigest)}`;

  return exact.length === 1;
});

const approveOwner = Effect.fn(function* ({ handoff, now, recovery }: OwnerApproval) {
  const sql = yield* SqliteClient;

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

      yield* sql`UPDATE browser_handoffs SET state='invalidated' WHERE ordinal<${handoff.ordinal} AND state='ready'`;
      yield* requireWrite(
        yield* sql`UPDATE browser_handoffs SET outcome='committed',state='ready' WHERE id=${handoff.id} RETURNING 1`
      );

      return Response.json(completionResult(user === undefined, recovery), {
        headers: { "cache-control": "no-store" },
      });
    })
  );
});

type Activation = Readonly<{
  handoff: Handoff;
  digest: string;
  recovery: Recovery;
}>;

const activate = Effect.fn(function* ({ handoff, digest, recovery }: Activation) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const proof = yield* checkHandoff(handoff, digest, now);

  if (proof === "invalid") return invalidProvider();

  if (proof === "committed") return accepted();

  const [later] =
    yield* sql`SELECT 1 FROM browser_handoffs WHERE state='ready' AND wrong_attempts<5 AND expires_at_ms>${now} AND ordinal>${handoff.ordinal} LIMIT 1`;

  if (later !== undefined) return invalidProvider();

  return yield* approveOwner({ handoff, now, recovery });
});

const reserveRecovery = Effect.fn(function* ({
  handoff,
  digest,
  env,
  recoveryDigest,
  required,
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
  recoveryDigest: Uint8Array;
  required: boolean;
}>) {
  const sql = yield* SqliteClient;

  if (!required) return 0;

  const [candidate] =
    yield* sql`UPDATE browser_handoffs SET recovery_generation=recovery_generation+1,recovery_digest=${recoveryDigest} WHERE id=${handoff.id} AND outcome='pending' RETURNING recovery_generation`;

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
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
}>) {
  if (freshSignup(handoff)) {
    yield* registerUserLifetime(env.MAINTENANCE, handoff.user_id);
  }

  const sql = yield* SqliteClient;
  const owner = freshSignup(handoff) || (yield* proveHandoffOwner(handoff));

  const missing =
    owner &&
    (yield* sql`SELECT 1 FROM backup_recovery_credentials WHERE user_id=${handoff.user_id}`)
      .length === 0;

  const code = sampleRecoveryCode();
  const recoveryDigest = yield* Effect.tryPromise(() => recoveryCodeDigest(code));

  const generation = yield* reserveRecovery({
    handoff,
    digest,
    env,
    recoveryDigest,
    required: missing,
  });

  const recovery = { code, recoveryDigest, generation };

  return yield* activate({ handoff, digest, recovery }).pipe(withStoreCapacity("growth"));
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

  if (handoff.intent === "oauth") return invalidProvider();

  if (proofState === "committed") return accepted();

  return yield* reserveAndActivate({ handoff, digest, env });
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
      SignupRecoveryCommitted: () => Effect.succeed(accepted()),
      SignupRecoveryInvalid: () => Effect.succeed(invalidProvider()),
      SignupRecoveryUnavailable: () => Effect.succeed(unavailable()),
    })
  );
});

const admitProviderOwner = (
  handoff: Handoff
): Effect.Effect<void, ApproverRefused | ApprovalUnavailable, SqliteClient | StoreAlarm> =>
  Effect.gen(function* () {
    const sql = yield* SqliteClient;
    const now = yield* Clock.currentTimeMillis;

    const [user] = yield* sql`SELECT id FROM users`;

    const established =
      user === undefined
        ? yield* establishUser(handoff, now, Option.none())
        : yield* proveHandoffOwner(handoff);

    if (!established) return yield* new ApproverRefused();

    yield* sql`UPDATE browser_handoffs SET state='invalidated' WHERE ordinal<${handoff.ordinal} AND state='ready'`;

    const fenced =
      yield* sql`UPDATE browser_handoffs SET outcome='committed',state='ready' WHERE id=${handoff.id} RETURNING 1`;

    if (fenced.length !== 1) return yield* new ApprovalUnavailable();
  }).pipe(
    Effect.catchTags({
      BootstrapCommitUnavailable: () => Effect.fail(new ApprovalUnavailable()),
      SchemaError: () => Effect.fail(new ApprovalUnavailable()),
      SqlError: () => Effect.fail(new ApprovalUnavailable()),
      UnknownError: () => Effect.fail(new ApprovalUnavailable()),
    })
  );

const screenProviderProof = Effect.fn(function* (handoff: Handoff, digest: string) {
  const sql = yield* SqliteClient;

  const erased = yield* sql`SELECT 1 FROM erasure_requests WHERE user_id=${handoff.user_id}`;

  if (erased.length !== 0) return "invalid" as const;

  yield* importHandoff(handoff);

  return yield* checkHandoff(handoff, digest, yield* Clock.currentTimeMillis);
});

const mismatchedApproval = ({
  handoff,
  pairing,
  requestId,
  owns,
}: Readonly<{
  handoff: Handoff;
  pairing: Readonly<{ pairingId: string; privateVerifier: string }>;
  requestId: string;
  owns: (user: string) => boolean;
}>): boolean =>
  !owns(handoff.user_id) ||
  handoff.pairing_id !== pairing.pairingId ||
  handoff.intent !== "oauth" ||
  handoff.review_request_id !== requestId;

export const proveProviderApproval = Effect.fn(
  function* ({
    handoff: id,
    pairing,
    requestId,
    env,
    owns,
  }: Readonly<{
    handoff: string;
    pairing: Readonly<{ pairingId: string; privateVerifier: string }>;
    requestId: string;
    env: Environment;
    owns: (user: string) => boolean;
  }>) {
    const lookup = yield* Effect.tryPromise((signal) =>
      env.DIRECTORY.getByName(directoryName).fetch(handoffInspectUrl, {
        method: "POST",
        body: id,
        signal,
      })
    );

    if (!lookup.ok) {
      return yield* lookup.status === missingStatus
        ? new ApproverRefused()
        : new ApprovalUnavailable();
    }

    const handoff = yield* Schema.decodeUnknownEffect(FrozenBrowserHandoff)(
      yield* Effect.tryPromise(() => lookup.json())
    );

    if (mismatchedApproval({ handoff, pairing, requestId, owns })) {
      return yield* new ApproverRefused();
    }

    const digest = yield* digestVerifier(pairing.privateVerifier);

    const proofState = yield* screenProviderProof(handoff, digest);

    if (proofState === "invalid") return yield* new ApproverRefused();

    if (unestablishedFirstAttempt(handoff)) {
      yield* registerUserLifetime(env.MAINTENANCE, handoff.user_id);
    }

    const sql = yield* SqliteClient;

    const [user] = yield* sql`SELECT id FROM users`;

    return {
      user: handoff.user_id,
      creates: user === undefined,
      admit: admitProviderOwner(handoff),
    };
  },
  Effect.catchTags({
    SchemaError: () => Effect.fail(new ApprovalUnavailable()),
    SqlError: () => Effect.fail(new ApprovalUnavailable()),
    UnknownError: () => Effect.fail(new ApprovalUnavailable()),
    UserRegistrationUnavailable: () => Effect.fail(new ApprovalUnavailable()),
    PlatformError: () => Effect.fail(new ApprovalUnavailable()),
  })
);
