import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { UserId } from "../../../../src/core/identity/contract";
import { freeForwardedEmailDeferredCap } from "../../../../src/core/ingestion/contract";
import {
  EmailAdmission,
  claimEmailAuthentication,
  decideEmailAdmission,
} from "../../../../src/core/ingestion/operations";
import { verifyEmailAuthentication } from "../../../../src/shell/ingestion/operations";
import { DkimKeyLookup } from "../../../../src/shell/outbound-http/operations";
import { CanonicalAdmissionUnavailable } from "../../../canonical-admission/contract";
import { resumePrivateUpload, userPrivateObjectPrefix } from "../../../private-objects/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../../runtime/sqlite/operations";
import { newId } from "../../../secret-material/operations";
import type { LocalIngestionEnvironment, LocalIngestionRequest } from "../../contract";
import { claimIngestionCapacity } from "../email-capacity";
import {
  maximumOutstandingUser,
  maximumRawBytes,
  maximumRetainedUser,
  readBounded,
  retentionMs,
} from "../email-envelope";
import { settleObservedOriginal, trackOriginalPut } from "../original-writers";
import { syncAnnouncedFilterRevision } from "../native-forwarding";
import { emailStageRetryMs, isResponse, nothing, parseReadableEmail, refused } from "./hops";
import { Sha256Digest } from "../../../../src/core/consent/contract";
import { confirmGmailForwarding, explainUnsupportedSender } from "./notices";
import { Receipt } from "./reading";
import { activateEmail, findAddressTimeZone } from "./receipts";

const authenticatedSender = Effect.fn(function* (bytes: Uint8Array) {
  const claim = claimEmailAuthentication({ raw: bytes, now: yield* Clock.currentTimeMillis });

  if (Option.isNone(claim)) return Option.none();
  const lookup = yield* DkimKeyLookup;
  const verified = yield* verifyEmailAuthentication({ claim: claim.value, lookup });

  return verified ? Option.some(claim.value.sender) : Option.none();
});

const emailAdmission = Effect.fn(function* (bytes: Uint8Array) {
  const parsed = yield* parseReadableEmail(bytes);

  return decideEmailAdmission({
    text: Option.flatMap(parsed, (email) => email.text),
    html: Option.flatMap(parsed, (email) => email.html),
    authenticated: yield* authenticatedSender(bytes),
  });
});

const existingReceipt = Effect.fn(function* (prior: unknown, state: unknown, now: number) {
  if (state === "expired" || state === "discarding") return refused();
  const receipt = yield* Schema.decodeUnknownEffect(Receipt)(prior);

  if (receipt.expires_at_ms <= now) return refused();

  return state === "queued" ? nothing() : receipt;
});

type ReceiptAdmission = Receipt["admission"];

const reserveEmail = Effect.fn(function* (
  { userId, id, part }: { userId: UserId; id: string; part: string },
  { digest, size, admission }: { digest: Sha256Digest; size: number; admission: ReceiptAdmission },
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const active = yield* findAddressTimeZone(userId, id, part);

  if (Option.isNone(active)) return refused();

  const [prior] =
    yield* sql`SELECT * FROM forwarded_email_receipts WHERE user_id=${userId} AND delivery_digest=${digest}`;

  if (prior !== undefined) {
    return yield* existingReceipt(prior, prior.state, now);
  }

  const [capacity] =
    yield* sql`SELECT count(*) AS retained,count(CASE WHEN outcome IS NULL AND state!='expired' THEN 1 END) AS pending,count(deferred_checked_at_ms) AS deferred FROM forwarded_email_receipts WHERE user_id=${userId} AND expires_at_ms>${now}`;

  if (
    capacity === undefined ||
    Number(capacity.pending) >= maximumOutstandingUser ||
    Number(capacity.retained) >= maximumRetainedUser ||
    Number(capacity.deferred) >= freeForwardedEmailDeferredCap
  ) {
    return refused();
  }

  const receipt = newId(),
    key = userPrivateObjectPrefix(userId) + "email/" + newId(),
    expires = now + retentionMs;

  const [inserted] =
    yield* sql`INSERT INTO forwarded_email_receipts(id,user_id,delivery_digest,object_key,byte_length,received_at_ms,expires_at_ms,time_zone,state,stage_checked_at_ms,forwarding_address_id,admission) VALUES(${receipt},${userId},${digest},${key},${size},${now},${expires},${active.value.time_zone},'storing',${now},${id},${admission}) RETURNING *`;

  yield* preserveStoreAlarm(storage, Math.min(expires, now + emailStageRetryMs));

  return yield* Schema.decodeUnknownEffect(Receipt)(inserted);
});

const storeEmail = Effect.fn(function* (
  {
    env,
    userId,
    id,
    part,
  }: { env: LocalIngestionEnvironment; userId: UserId; id: string; part: string },
  { bytes, digest }: { bytes: Uint8Array; digest: Sha256Digest },
  reserved: Receipt
) {
  const canWrite = Effect.gen(function* () {
    const sql = yield* SqliteClient;

    if (Option.isNone(yield* findAddressTimeZone(userId, id, part))) return false;
    const now = yield* Clock.currentTimeMillis;

    const [stored] =
      yield* sql`SELECT 1 FROM forwarded_email_receipts WHERE user_id=${userId} AND id=${reserved.id} AND state='storing' AND capacity_claimed=1 AND expires_at_ms>${now}`;

    return stored !== undefined;
  });

  const head = yield* Effect.tryPromise(() => env.EMAIL_BUCKET.head(reserved.object_key));
  yield* settleObservedOriginal("email", reserved.object_key, Option.fromNullOr(head));

  if (
    head?.customMetadata?.purpose !== "forwarded-email" ||
    head.customMetadata.sha256 !== digest
  ) {
    yield* resumePrivateUpload(
      {
        bucket: env.EMAIL_BUCKET,
        put: (key, bytes, options) =>
          trackOriginalPut(
            { bucket: env.EMAIL_BUCKET, kind: "email", user: userId },
            { key, bytes, options }
          ),
        key: reserved.object_key,
        userId,
        bytes,
        authorise: canWrite,
        digest: Option.some(Uint8Array.fromHex(digest)),
        predecessor: Option.none(),
        metadata: {
          purpose: "forwarded-email",
          sha256: digest,
          expiresAtMs: String(reserved.expires_at_ms),
        },
      },
      Option.fromNullOr(head)
    );
  }

  return { canWrite };
});

const readRequestMaterial = Effect.fn(function* (request: Request) {
  const size = Number(request.headers.get("fidy-email-size"));

  if (request.body === null || !Number.isSafeInteger(size) || size < 1 || size > maximumRawBytes) {
    return Option.none();
  }

  const bytes = yield* readBounded(request.body);

  if (bytes.length !== size) return Option.none();
  const admission = yield* emailAdmission(bytes);

  return EmailAdmission.$is("Refused")(admission)
    ? Option.none()
    : Option.some({ bytes, admission });
});

const retainEmail = Effect.fn(function* (
  {
    env,
    userId,
    id,
    part,
    storage,
  }: {
    env: LocalIngestionEnvironment;
    userId: UserId;
    id: string;
    part: string;
    storage: DurableObjectStorage;
  },
  {
    bytes,
    digest,
    admission,
  }: { bytes: Uint8Array; digest: Sha256Digest; admission: ReceiptAdmission }
) {
  const reserved = yield* withStoreCapacity("growth")(
    reserveEmail({ userId, id, part }, { digest, size: bytes.length, admission }, storage)
  );

  if (isResponse(reserved)) return reserved;

  if (
    !(yield* claimIngestionCapacity(
      { directory: env.DIRECTORY, purpose: "email" },
      reserved.id,
      storage
    ))
  ) {
    return refused();
  }

  const { canWrite } = yield* storeEmail({ env, userId, id, part }, { bytes, digest }, reserved);

  return yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      if (!(yield* canWrite)) {
        const sql = yield* SqliteClient;

        const disposition =
          yield* sql`UPDATE forwarded_email_receipts SET state='discarding' WHERE id=${reserved.id} AND user_id=${userId} AND state='storing' AND expires_at_ms>${current} RETURNING id`;

        if (disposition.length > 0) yield* preserveStoreAlarm(storage, current);

        return refused();
      }

      yield* activateEmail(userId, reserved.id, current);
      yield* preserveStoreAlarm(storage, current);

      return nothing();
    })
  );
});

const header = (request: Request, name: string): Option.Option<string> =>
  Option.fromNullOr(request.headers.get(name));

const arrivalRoute = (
  request: Request,
  owns: (user: string) => boolean
): Option.Option<Readonly<{ userId: UserId; id: string; part: string }>> =>
  Option.all({
    userId: Option.filter(
      Option.flatMap(header(request, "fidy-user-id"), Schema.decodeUnknownOption(UserId)),
      owns
    ),
    id: header(request, "fidy-email-route"),
    part: header(request, "fidy-email-recipient"),
  });

export const admitEmail = Effect.fn(
  function* ({ request, env, owns, storage }: LocalIngestionRequest) {
    const route = arrivalRoute(request, owns);

    if (Option.isNone(route)) return refused();
    const { userId, id, part } = route.value;
    const before = yield* findAddressTimeZone(userId, id, part);

    if (Option.isNone(before)) return refused();
    yield* syncAnnouncedFilterRevision(userId, storage);
    const material = yield* readRequestMaterial(request);

    if (Option.isNone(material)) return refused();
    const { bytes, admission } = material.value;

    const digest = Sha256Digest.make(
      Hex.encode(
        new Uint8Array(
          yield* Effect.tryPromise(() => crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)))
        )
      )
    );

    const owner = { env, userId, id, part, storage };

    return yield* EmailAdmission.$match(admission, {
      GmailForwardingVerification: ({ confirmation }) =>
        confirmGmailForwarding({
          user: userId,
          digest,
          confirmation,
          directory: env.DIRECTORY,
          storage,
        }).pipe(Effect.map((confirmed) => (confirmed === "accepted" ? nothing() : refused()))),
      ManualForward: () => retainEmail(owner, { bytes, digest, admission: "manual" }),
      AutomaticForward: () => retainEmail(owner, { bytes, digest, admission: "automatic" }),
      UnsupportedManualForward: () =>
        explainUnsupportedSender({ user: userId, digest, storage }).pipe(Effect.as(refused())),
      Refused: () => Effect.succeed(refused()),
    });
  },
  Effect.mapError((cause) => new CanonicalAdmissionUnavailable({ cause }))
);
