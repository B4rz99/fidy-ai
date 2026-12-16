import { Clock, Data, DateTime, Effect, Option, Predicate, Redacted, Schema } from "effect";
import { Hex } from "effect/encoding";
import {
  BillingEmail,
  type EnrollmentAvailability,
  EnrollmentDecisions,
  type EnrollmentMethod,
  type PaymentEnrollmentType,
  PaymentRequestId,
  type PaymentSubmissionType,
  type PriceId,
  type SubmitPaymentEnrollmentPayload,
  type SubscriptionEnrollmentClient,
} from "@/transport/client";
import { type CardFields, tokenizeCardWithWompi } from "@/transport/wompi-tokenization";
import { withApprovedNequiWithWompi } from "@/transport/wompi-nequi";
import {
  type DaviplataAuthorizationFailed,
  type DaviplataFields,
  startDaviplataWithWompi,
} from "@/transport/wompi-daviplata";
import { type DaviplataChallenge, openDaviplataChallenge } from "./daviplata-challenge";
import { paymentSubmissionIsTerminal } from "./payment-status";
import { reportBrowserDefect } from "@/transport/browser-defects";

export type Enrollment = PaymentEnrollmentType;

export type PaymentSubmission = PaymentSubmissionType;

export class DaviplataSetupFailed extends Data.TaggedError("DaviplataSetupFailed")<{
  readonly status: "refused" | "uncertain";
}> {}

class EnrollmentSubmissionFailed extends Data.TaggedError("EnrollmentSubmissionFailed")<{}> {}

export type PreparedEnrollment = Extract<Enrollment, { status: "prepared" }>;

const uuidByteCount = 16;

const uuidVersionByteIndex = 6;

const uuidVariantByteIndex = 8;

const uuidVersionMask = 0x0f;

const uuidVersionBits = 0x40;

const uuidVariantMask = 0x3f;

const uuidVariantBits = 0x80;

const firstUuidSectionEnd = 8;

const secondUuidSectionEnd = 12;

const thirdUuidSectionEnd = 16;

const fourthUuidSectionEnd = 20;

const makePaymentRequestId = (): ReturnType<typeof PaymentRequestId.make> => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(uuidByteCount));
  bytes[uuidVersionByteIndex] =
    ((bytes[uuidVersionByteIndex] ?? 0) & uuidVersionMask) | uuidVersionBits;
  bytes[uuidVariantByteIndex] =
    ((bytes[uuidVariantByteIndex] ?? 0) & uuidVariantMask) | uuidVariantBits;
  const hex = Hex.encode(bytes);

  return PaymentRequestId.make(
    `${hex.slice(0, firstUuidSectionEnd)}-${hex.slice(firstUuidSectionEnd, secondUuidSectionEnd)}-${hex.slice(secondUuidSectionEnd, thirdUuidSectionEnd)}-${hex.slice(thirdUuidSectionEnd, fourthUuidSectionEnd)}-${hex.slice(fourthUuidSectionEnd)}`
  );
};

type PendingPayment = Extract<PaymentSubmission, { status: "payment-pending" }>;

export type NequiFields = Readonly<{
  method: "nequi";
  phoneNumber: Redacted.Redacted<string>;
  clearPhone: () => void;
  onAwaiting: () => void;
  signal: AbortSignal;
}>;

export type PaymentFields =
  | (CardFields & Readonly<{ signal: Option.Option<AbortSignal> }>)
  | NequiFields;

export const clearNequiPhone = (fields?: PaymentFields): void => {
  if (fields === undefined || !("method" in fields)) return;
  Redacted.wipeUnsafe(fields.phoneNumber);

  try {
    fields.clearPhone();
  } catch {
    reportBrowserDefect("client_defect");
  }
};

type SubmissionOptions = Readonly<{
  fields: Option.Option<PaymentFields>;
  signal: Option.Option<AbortSignal>;
}>;

export type EnrollmentGateway = Readonly<{
  availability: (signal?: AbortSignal) => Promise<EnrollmentAvailability>;
  startDaviplata: (
    enrollment: PreparedEnrollment,
    billingEmail: string,
    fields: DaviplataFields & Readonly<{ signal: AbortSignal }>
  ) => Promise<DaviplataChallenge>;
  prepare: (
    priceId: PriceId,
    method?: EnrollmentMethod,
    options?: Readonly<{ signal: AbortSignal; replaceFailedSource: boolean }>
  ) => Promise<Enrollment>;
  submit: (
    enrollment: PreparedEnrollment,
    billingEmail: string,
    options?: SubmissionOptions
  ) => Promise<PaymentSubmission>;
  continue: (
    enrollmentId: PreparedEnrollment["enrollmentId"],
    billingEmail: string,
    signal?: AbortSignal
  ) => Promise<PaymentSubmission>;
  observeBillingAttempt: (
    enrollmentId: PreparedEnrollment["enrollmentId"],
    billingAttemptId: PendingPayment["billingAttempt"]["id"],
    signal?: AbortSignal
  ) => Promise<PaymentSubmission>;
  status: (
    enrollmentId: PreparedEnrollment["enrollmentId"],
    signal?: AbortSignal
  ) => Promise<Enrollment>;
  resume: (
    enrollmentId: PreparedEnrollment["enrollmentId"],
    signal?: AbortSignal
  ) => Promise<
    Option.Option<
      Readonly<{
        submission: PaymentSubmission;
        billingEmail: string;
      }>
    >
  >;
}>;

const executionOptions = (signal?: AbortSignal): Partial<Readonly<{ signal: AbortSignal }>> =>
  signal === undefined ? {} : { signal };

type PaymentRequestStore = Map<string, ReturnType<typeof PaymentRequestId.make>>;

const paymentRequestStoragePrefix = "fidy.payment-request.";

const billingEmailStoragePrefix = "fidy.billing-email.";

type EnrollmentIdentity = Readonly<{ enrollmentId: PreparedEnrollment["enrollmentId"] }>;

const paymentRequestStorageKey = (enrollment: EnrollmentIdentity): string =>
  `${paymentRequestStoragePrefix}${enrollment.enrollmentId}`;

const billingEmailStorageKey = (enrollment: EnrollmentIdentity): string =>
  `${billingEmailStoragePrefix}${enrollment.enrollmentId}`;

const paymentRequestFor = (
  paymentRequests: PaymentRequestStore,
  enrollment: EnrollmentIdentity
): ReturnType<typeof PaymentRequestId.make> => {
  const existing = paymentRequests.get(enrollment.enrollmentId);

  if (existing !== undefined) return existing;

  const persisted = Schema.decodeUnknownOption(PaymentRequestId)(
    globalThis.sessionStorage.getItem(paymentRequestStorageKey(enrollment))
  );

  if (Option.isSome(persisted)) {
    paymentRequests.set(enrollment.enrollmentId, persisted.value);

    return persisted.value;
  }

  const created = makePaymentRequestId();
  paymentRequests.set(enrollment.enrollmentId, created);
  globalThis.sessionStorage.setItem(paymentRequestStorageKey(enrollment), created);

  return created;
};

const completed = (
  paymentRequests: PaymentRequestStore,
  enrollment: EnrollmentIdentity,
  request: Promise<PaymentSubmission>
): Promise<PaymentSubmission> =>
  request.then((submission) => {
    if (paymentSubmissionIsTerminal(submission)) {
      paymentRequests.delete(enrollment.enrollmentId);
      globalThis.sessionStorage.removeItem(paymentRequestStorageKey(enrollment));
      globalThis.sessionStorage.removeItem(billingEmailStorageKey(enrollment));
    }

    return submission;
  });

type SubmissionFacts = Pick<
  SubmitPaymentEnrollmentPayload,
  "enrollmentId" | "paymentRequestId" | "billingEmail" | "decisions"
>;

const submissionFacts = (
  paymentRequests: PaymentRequestStore,
  enrollment: EnrollmentIdentity,
  billingEmail: string
): SubmissionFacts => ({
  enrollmentId: enrollment.enrollmentId,
  paymentRequestId: paymentRequestFor(paymentRequests, enrollment),
  billingEmail: BillingEmail.make(billingEmail),
  decisions: EnrollmentDecisions.make({
    acceptedEndUserPolicy: true,
    acceptedPersonalDataAuthorization: true,
    authorizedRecurringCharges: true,
  }),
});

type NewSourceInput = Readonly<{
  client: SubscriptionEnrollmentClient;
  enrollment: PreparedEnrollment;
  facts: SubmissionFacts;
  fields: PaymentFields;
  signal: Option.Option<AbortSignal>;
}>;

const submitNequiSource = ({
  client,
  enrollment,
  facts,
  fields,
  signal,
}: Omit<NewSourceInput, "fields"> &
  Readonly<{ fields: NequiFields }>): Promise<PaymentSubmission> => {
  const authorizationSignal = Option.match(signal, {
    onNone: () => fields.signal,
    onSome: (signal) => AbortSignal.any([fields.signal, signal]),
  });

  let phoneCleared = false;

  const clearPhone = (): void => {
    Redacted.wipeUnsafe(fields.phoneNumber);

    if (phoneCleared) return;
    phoneCleared = true;

    try {
      fields.clearPhone();
    } catch {
      reportBrowserDefect("client_defect");
    }
  };

  return client
    .execute(
      (transport) =>
        Effect.suspend(() =>
          authorizationSignal.aborted
            ? Effect.interrupt
            : withApprovedNequiWithWompi(
                {
                  publicKey: enrollment.wompiPublicKey,
                  phoneNumber: fields.phoneNumber,
                  fetchImplementation: globalThis.fetch.bind(globalThis),
                  clearPhone,
                  onAwaiting: fields.onAwaiting,
                },
                (nequiToken) =>
                  authorizationSignal.aborted
                    ? Effect.interrupt
                    : transport.subscriptionEnrollment.submit({
                        payload: {
                          paymentSourceMode: "create",
                          method: "nequi",
                          ...facts,
                          nequiToken,
                        },
                      })
              )
        ),
      { signal: authorizationSignal }
    )
    .finally(clearPhone);
};

const submitNewSource = (input: NewSourceInput): Promise<PaymentSubmission> => {
  const { client, enrollment, facts, fields, signal } = input;

  if (enrollment.method === "nequi") {
    return "method" in fields
      ? submitNequiSource({ ...input, fields })
      : Promise.reject(new EnrollmentSubmissionFailed());
  }

  if (enrollment.method !== "card" || "method" in fields) {
    clearNequiPhone(fields);

    return Promise.reject(new EnrollmentSubmissionFailed());
  }

  const publicKey = enrollment.wompiPublicKey;
  const expiresAt = enrollment.expiresAt.epochMilliseconds;
  const enrollmentId = enrollment.enrollmentId;

  return client.execute(
    (transport) =>
      tokenizeCardWithWompi(publicKey, fields, globalThis.fetch.bind(globalThis)).pipe(
        Effect.map(Redacted.make),
        Effect.flatMap((cardToken) =>
          Effect.gen(function* () {
            if (
              (yield* Clock.currentTimeMillis) >= expiresAt ||
              enrollment.wompiPublicKey !== publicKey ||
              enrollment.enrollmentId !== enrollmentId
            ) {
              return yield* new EnrollmentSubmissionFailed();
            }

            return yield* transport.subscriptionEnrollment.submit({
              payload: {
                paymentSourceMode: "create",
                method: "card",
                ...facts,
                cardToken,
              },
            });
          }).pipe(Effect.ensuring(Effect.sync(() => Redacted.wipeUnsafe(cardToken))))
        )
      ),
    fields.signal.pipe(
      Option.orElse(() => signal),
      Option.map((fieldSignal) => AbortSignal.any([fieldSignal, ...Option.toArray(signal)])),
      Option.getOrUndefined,
      executionOptions
    )
  );
};

const reserveCard = (
  authorizedCards: Set<string>,
  enrollment: PreparedEnrollment,
  fields: Option.Option<PaymentFields>
): boolean => {
  if (enrollment.method !== "card" || enrollment.paymentSourceMode !== "create") {
    return true;
  }

  if (
    authorizedCards.has(enrollment.enrollmentId) ||
    DateTime.nowUnsafe().epochMilliseconds >= enrollment.expiresAt.epochMilliseconds ||
    Option.isNone(fields) ||
    "method" in fields.value
  ) {
    return false;
  }

  authorizedCards.add(enrollment.enrollmentId);

  return true;
};

const makeSubmit = (
  clientService: SubscriptionEnrollmentClient,
  paymentRequests: PaymentRequestStore
): EnrollmentGateway["submit"] => {
  const authorizedCards = new Set<string>();

  return (enrollment, billingEmail, options = { fields: Option.none(), signal: Option.none() }) => {
    const { fields, signal } = options;

    try {
      if (!reserveCard(authorizedCards, enrollment, fields)) {
        fields.pipe(Option.getOrUndefined, clearNequiPhone);

        return Promise.reject(new EnrollmentSubmissionFailed());
      }

      globalThis.sessionStorage.setItem(billingEmailStorageKey(enrollment), billingEmail);
      const common = submissionFacts(paymentRequests, enrollment, billingEmail);

      if (enrollment.paymentSourceMode === "reuse") {
        fields.pipe(Option.getOrUndefined, clearNequiPhone);

        return completed(
          paymentRequests,
          enrollment,
          clientService.execute(
            (client) =>
              client.subscriptionEnrollment.submit({
                payload: { paymentSourceMode: "reuse", ...common },
              }),
            signal.pipe(Option.getOrUndefined, executionOptions)
          )
        );
      }

      if (Option.isNone(fields)) {
        return Promise.reject(new EnrollmentSubmissionFailed());
      }

      return completed(
        paymentRequests,
        enrollment,
        submitNewSource({
          client: clientService,
          enrollment,
          facts: common,
          fields: fields.value,
          signal,
        })
      );
    } catch (error) {
      fields.pipe(Option.getOrUndefined, clearNequiPhone);
      throw error;
    }
  };
};

const makeContinue =
  (
    clientService: SubscriptionEnrollmentClient,
    paymentRequests: PaymentRequestStore
  ): EnrollmentGateway["continue"] =>
  (enrollmentId, billingEmail, signal) => {
    const enrollment = { enrollmentId };

    return completed(
      paymentRequests,
      enrollment,
      clientService.execute(
        (client) =>
          client.subscriptionEnrollment.submit({
            payload: {
              paymentSourceMode: "reuse",
              enrollmentId,
              paymentRequestId: paymentRequestFor(paymentRequests, enrollment),
              billingEmail: BillingEmail.make(billingEmail),
              decisions: EnrollmentDecisions.make({
                acceptedEndUserPolicy: true,
                acceptedPersonalDataAuthorization: true,
                authorizedRecurringCharges: true,
              }),
            },
          }),
        executionOptions(signal)
      )
    );
  };

const daviplataSetupFailure = (
  error: EnrollmentSubmissionFailed | DaviplataAuthorizationFailed
): DaviplataSetupFailed =>
  new DaviplataSetupFailed({
    status: Predicate.isTagged(error, "EnrollmentSubmissionFailed") ? "refused" : error.status,
  });

const submitDaviplata =
  (
    client: SubscriptionEnrollmentClient,
    paymentRequests: PaymentRequestStore,
    context: Readonly<{ enrollment: PreparedEnrollment; facts: SubmissionFacts }>
  ): Parameters<typeof openDaviplataChallenge>[0]["submitApproved"] =>
  (daviplataToken, signal) =>
    completed(
      paymentRequests,
      context.enrollment,
      client.execute(
        (transport) =>
          transport.subscriptionEnrollment.submit({
            payload: {
              ...context.facts,
              paymentSourceMode: "create",
              method: "daviplata",
              daviplataToken,
            },
          }),
        { signal }
      )
    );

const admitDaviplata = (started: Set<string>, enrollment: PreparedEnrollment): boolean => {
  if (
    enrollment.method !== "daviplata" ||
    enrollment.paymentSourceMode !== "create" ||
    started.has(enrollment.enrollmentId)
  ) {
    return false;
  }

  started.add(enrollment.enrollmentId);

  return true;
};

const makeStartDaviplata = (
  client: SubscriptionEnrollmentClient,
  paymentRequests: PaymentRequestStore
): EnrollmentGateway["startDaviplata"] => {
  const started = new Set<string>();

  return (enrollment, billingEmail, fields) => {
    const admitted = admitDaviplata(started, enrollment);

    return client
      .execute(
        () =>
          Effect.gen(function* () {
            if (!admitted || enrollment.method !== "daviplata") {
              return yield* new EnrollmentSubmissionFailed();
            }

            const facts = submissionFacts(paymentRequests, enrollment, billingEmail);
            const signal = AbortSignal.any([fields.signal, client.signal]);

            const provider = yield* startDaviplataWithWompi({
              publicKey: enrollment.wompiPublicKey,
              policy: enrollment.daviplataOtpPolicy,
              fields,
              fetchImplementation: globalThis.fetch.bind(globalThis),
              signal,
              expiresAt: enrollment.expiresAt.epochMilliseconds,
            });

            globalThis.sessionStorage.setItem(billingEmailStorageKey(enrollment), billingEmail);

            return openDaviplataChallenge({
              provider,
              client,
              submitApproved: submitDaviplata(client, paymentRequests, { enrollment, facts }),
            });
          }).pipe(Effect.catch((error) => error.pipe(daviplataSetupFailure, Effect.succeed))),
        { signal: fields.signal }
      )
      .then((result) => {
        if (Predicate.isTagged(result, "DaviplataSetupFailed")) {
          throw result;
        }

        return result;
      })
      .finally(() => {
        Redacted.wipeUnsafe(fields.documentNumber);
        Redacted.wipeUnsafe(fields.productNumber);
      });
  };
};

const makePrepare =
  (clientService: SubscriptionEnrollmentClient): EnrollmentGateway["prepare"] =>
  (priceId, method = "card", options) =>
    clientService.execute(
      (client) =>
        client.subscriptionEnrollment.prepare({
          payload: {
            priceId,
            method,
            ...Option.match(
              Option.liftPredicate(true, () => options?.replaceFailedSource === true),
              { onNone: () => ({}), onSome: (replaceFailedSource) => ({ replaceFailedSource }) }
            ),
          },
        }),
      executionOptions(options?.signal)
    );

export const createEnrollmentGateway = (
  clientService: SubscriptionEnrollmentClient
): EnrollmentGateway => {
  const paymentRequests: PaymentRequestStore = new Map();

  return {
    availability: (signal) =>
      clientService.execute(
        (client) => client.subscriptionEnrollment.availability({}),
        executionOptions(signal)
      ),
    startDaviplata: makeStartDaviplata(clientService, paymentRequests),
    continue: makeContinue(clientService, paymentRequests),
    resume: (enrollmentId, signal): ReturnType<EnrollmentGateway["resume"]> => {
      const enrollment = { enrollmentId };

      const paymentRequest = Schema.decodeUnknownOption(PaymentRequestId)(
        globalThis.sessionStorage.getItem(paymentRequestStorageKey(enrollment))
      );

      const email = Schema.decodeUnknownOption(BillingEmail)(
        globalThis.sessionStorage.getItem(billingEmailStorageKey(enrollment))
      );

      if (Option.isNone(paymentRequest) || Option.isNone(email)) {
        return Promise.resolve(Option.none());
      }

      paymentRequests.set(enrollmentId, paymentRequest.value);

      return makeContinue(clientService, paymentRequests)(enrollmentId, email.value, signal).then(
        (submission) => Option.some({ submission, billingEmail: email.value })
      );
    },
    observeBillingAttempt: (enrollmentId, billingAttemptId, signal) =>
      completed(
        paymentRequests,
        { enrollmentId },
        clientService
          .execute(
            (client) =>
              client.subscriptionEnrollment.billingAttempt({ params: { billingAttemptId } }),
            executionOptions(signal)
          )
          .then((billingAttempt) => ({
            status: "payment-pending" as const,
            enrollmentId,
            billingAttempt,
          }))
      ),
    prepare: makePrepare(clientService),
    status: (enrollmentId, signal) =>
      clientService.execute(
        (client) => client.subscriptionEnrollment.status({ params: { enrollmentId } }),
        executionOptions(signal)
      ),
    submit: makeSubmit(clientService, paymentRequests),
  };
};
