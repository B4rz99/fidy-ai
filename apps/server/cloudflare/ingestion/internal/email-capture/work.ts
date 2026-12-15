import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { listLaunchCategories } from "../../../../src/categories/decisions.pure";
import { UserId } from "../../../../src/core/identity/contract";
import { EmailInterpretationReviewReason } from "../../../../src/core/ingestion/contract";
import { CapturedInterpretationContext } from "../../../../src/interpretation-evidence/model.pure";
import {
  HostedInferenceError,
  HostedInferenceFailureReason,
  type HostedInferenceService,
} from "../../../../src/shell/hosted-inference/contract";
import {
  NotificationEmailInterpretation,
  NotificationEmailModelOutcome,
} from "../../../../src/shell/ingestion/contract";
import {
  categorizeNotificationEmail,
  extractNotificationEmail,
  readNotificationEmail,
} from "../../../../src/shell/ingestion/operations";
import type { OpenAiEnvironment } from "../../../ai/contract";
import { LocalHostedInference } from "../../../ai/runtime";
import { matchLocalKeywordRule } from "../../../../src/categories/categories";
import { userPrivateObjectPrefix } from "../../../private-objects/operations";
import {
  chargeLocalProvider,
  reserveSharedProviderSpend,
} from "../../../resource-admission/operations";
import { withStoreCapacity } from "../../../runtime/sqlite/operations";
import { ForwardedEmailWork, type LocalIngestionEnvironment } from "../../contract";
import { settleSharedEmailCapacity } from "../email-capacity";
import { type ReadableEmail, fail, nothing, parseReadableEmail } from "./hops";
import { EmailReading, type Receipt, anonymizeStructure } from "./reading";
import { findLiveReceipt, findPriorCapture, settleEmail } from "./receipts";

type Inference<Requirements> = Effect.Effect<
  HostedInferenceService<Requirements>,
  HostedInferenceError
>;

const admitEmailModel = Effect.fn(
  function* (input: {
    directory: LocalIngestionEnvironment["DIRECTORY"];
    user: UserId;
    receiptId: string;
    units: number;
  }) {
    const work = { phase: "model" as const, units: input.units };
    const now = yield* Clock.currentTimeMillis;

    if (Option.isNone(yield* findLiveReceipt(input.user, input.receiptId, now))) return false;

    if (!(yield* reserveSharedProviderSpend(input.directory, work))) return false;

    return yield* Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      return (
        Option.isSome(yield* findLiveReceipt(input.user, input.receiptId, current)) &&
        (yield* chargeLocalProvider(work, "user", current))
      );
    }).pipe(withStoreCapacity("required"));
  },
  Effect.tapError(Effect.logDebug),
  Effect.mapError(
    () =>
      new HostedInferenceError({
        reason: HostedInferenceFailureReason.AdmissionUnavailable(),
        retryable: false,
        retryAfter: Option.none(),
      })
  )
);

const matchesEmailObject = (object: R2ObjectBody, receipt: Receipt): boolean =>
  object.size === receipt.byte_length &&
  object.checksums.sha256 !== undefined &&
  Hex.encode(new Uint8Array(object.checksums.sha256)) === receipt.delivery_digest;

const readEmail = Effect.fnUntraced(function* <Requirements>(
  email: ReadableEmail,
  receipt: Receipt,
  inference: Inference<Requirements>
) {
  const context = yield* Schema.decodeEffect(CapturedInterpretationContext)({
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: receipt.time_zone,
  });

  const receivedAt = DateTime.makeUnsafe(receipt.received_at_ms);

  return yield* NotificationEmailInterpretation.$match(
    readNotificationEmail({ email: { ...email, receivedAt }, context }),
    {
      NeedsReview: ({ reason }) => Effect.succeed(EmailReading.Unread({ reason })),
      Interpreted: (interpreted) => Effect.succeed(EmailReading.Extracted(interpreted)),
      Unrecognized: ({ modelInput }) =>
        extractNotificationEmail({ modelInput, timeZone: receipt.time_zone, inference }).pipe(
          Effect.map(
            NotificationEmailModelOutcome.$match({
              NeedsReview: ({ reason }) => EmailReading.Unread({ reason }),
              ModelExtracted: (extracted) =>
                EmailReading.Extracted({ ...extracted, description: modelInput.text }),
            })
          )
        ),
    }
  );
});

const categorizeEmail = Effect.fnUntraced(function* <Requirements>(
  user: UserId,
  reading: EmailReading,
  inference: Inference<Requirements>
) {
  if (!EmailReading.$is("Extracted")(reading)) return Option.none();

  const rule = yield* matchLocalKeywordRule({
    userId: user,
    counterparty: reading.extraction.counterparty,
  });

  if (Option.isSome(rule)) return rule;

  return yield* categorizeNotificationEmail({
    extraction: reading.extraction,
    description: reading.description,
    categories: listLaunchCategories(),
    inference,
  });
});

const isInterpretationReason = Schema.is(EmailInterpretationReviewReason);

const sampleOf = (
  email: Option.Option<ReadableEmail>,
  reading: EmailReading
): Option.Option<string> =>
  EmailReading.$is("Unread")(reading) && isInterpretationReason(reading.reason)
    ? Option.none()
    : Option.some(anonymizeStructure(Option.flatMap(email, ({ html }) => html)));

export const processEmail = Effect.fn(function* ({
  request,
  env,
  owns,
  storage,
}: Readonly<{
  request: Request;
  env: LocalIngestionEnvironment & OpenAiEnvironment;
  owns: (user: string) => boolean;
  storage: DurableObjectStorage;
}>) {
  const work = yield* Schema.decodeUnknownEffect(ForwardedEmailWork)(
    yield* Effect.tryPromise(() => request.json())
  );

  if (!owns(work.userId)) return new Response(null, { status: 404 });
  const user = UserId.make(work.userId);
  const live = yield* findLiveReceipt(user, work.receiptId, yield* Clock.currentTimeMillis);

  if (Option.isNone(live)) return nothing();
  const receipt = live.value;

  if (!receipt.object_key.startsWith(userPrivateObjectPrefix(user) + "email/")) {
    return yield* fail();
  }

  const object = yield* Effect.tryPromise(() => env.EMAIL_BUCKET.get(receipt.object_key));

  if (object === null || !matchesEmailObject(object, receipt)) return yield* fail();
  const email = yield* parseReadableEmail(yield* Effect.tryPromise(() => object.arrayBuffer()));

  const inference = LocalHostedInference.make({
    environment: env,
    admit: (units) =>
      admitEmailModel({ directory: env.DIRECTORY, user, receiptId: receipt.id, units }),
  });

  const reading = yield* Option.match(email, {
    onNone: () => Effect.succeed(EmailReading.Unread({ reason: "unsupported-content" })),
    onSome: (readable) => readEmail(readable, receipt, inference),
  });

  const prior = yield* findPriorCapture(user, reading);

  const category = Option.isSome(prior)
    ? Option.none()
    : yield* categorizeEmail(user, reading, inference);

  const committed = yield* withStoreCapacity("growth")(
    settleEmail({ user, receipt, storage }, { reading, category, sample: sampleOf(email, reading) })
  );

  if (Option.isNone(committed)) return nothing();
  yield* settleSharedEmailCapacity(env.DIRECTORY, receipt.id);

  return nothing();
});
