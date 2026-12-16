import { Data, DateTime, Effect, Option, Predicate, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { BillingEmail, type EnrollmentMethod } from "@/transport/client";
import type { PriceId, SubscriptionOffer, SubscriptionOffers } from "./presentation";
import {
  type Enrollment,
  type EnrollmentGateway,
  type PaymentFields,
  type PaymentSubmission,
  type PreparedEnrollment,
  clearNequiPhone,
} from "./enrollment-gateway";
import { createEnrollmentCommand } from "./enrollment-command";
import { isAwaitingPaymentStatus, paymentStatusRefreshDelay } from "./payment-status";

const maximumPaymentStatusRefreshes = 65;

type PaymentFlowState = Data.TaggedEnum<{
  Enrollment: Readonly<{ value: Enrollment }>;
  PaymentSubmission: Readonly<{
    value: PaymentSubmission;
    billingEmail: string;
    prepared: Option.Option<PreparedEnrollment>;
  }>;
}>;

const PaymentFlowState = Data.taggedEnum<PaymentFlowState>();

type PaymentSubmissionFlowState = Data.TaggedEnum.Value<PaymentFlowState, "PaymentSubmission">;

const enrollmentFlow = (value: Enrollment): PaymentFlowState =>
  PaymentFlowState.Enrollment({ value });

const submissionFlow = (
  value: PaymentSubmission,
  billingEmail: string,
  prepared: Option.Option<PreparedEnrollment>
): PaymentSubmissionFlowState =>
  PaymentFlowState.PaymentSubmission({ value, billingEmail, prepared });

const preparePaymentFlow = Effect.fn(function* (
  gateway: EnrollmentGateway,
  priceId: PriceId,
  options: Readonly<{ method: EnrollmentMethod; replaceFailedSource: boolean }>
) {
  const prepared = yield* Effect.tryPromise({
    try: (signal) =>
      gateway.prepare(priceId, options.method, {
        signal,
        replaceFailedSource: options.replaceFailedSource,
      }),
    catch: () => new EnrollmentInteractionFailed(),
  });

  if (
    prepared.method !== options.method ||
    (prepared.status === "prepared" ? prepared.price.id : prepared.priceId) !== priceId
  ) {
    return yield* new EnrollmentInteractionFailed();
  }

  if (!canResumeEnrollment(prepared)) return enrollmentFlow(prepared);

  const resumed = yield* Effect.tryPromise({
    try: (signal) => gateway.resume(prepared.enrollmentId, signal),
    catch: () => new EnrollmentInteractionFailed(),
  }).pipe(Effect.catchCause(() => Effect.succeedNone));

  return Option.match(resumed, {
    onNone: () => enrollmentFlow(prepared),
    onSome: ({ submission, billingEmail }) =>
      submissionFlow(submission, billingEmail, Option.none()),
  });
});

const pageIsHidden = (): boolean => globalThis.document.visibilityState === "hidden";

const awaitVisiblePage = (): Effect.Effect<boolean> => {
  if (!pageIsHidden()) return Effect.succeed(false);

  return Effect.callback<boolean>((resume) => {
    const onVisibilityChange = (): void => {
      if (pageIsHidden()) return;
      globalThis.document.removeEventListener("visibilitychange", onVisibilityChange);
      resume(Effect.succeed(true));
    };

    globalThis.document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();

    return Effect.sync(() =>
      globalThis.document.removeEventListener("visibilitychange", onVisibilityChange)
    );
  });
};

class EnrollmentInteractionFailed extends Data.TaggedError("EnrollmentInteractionFailed")<{}> {}

const refreshPaymentUntilTerminal = Effect.fn(function* (
  gateway: EnrollmentGateway,
  initial: PaymentSubmissionFlowState,
  observation: { publish: (current: PaymentSubmissionFlowState) => void; budget: { reads: number } }
) {
  const { publish, budget } = observation;
  let current = initial;

  while (isAwaitingPaymentStatus(current.value) && budget.reads < maximumPaymentStatusRefreshes) {
    const resumedFromHiddenPage = yield* awaitVisiblePage();

    if (!resumedFromHiddenPage) yield* Effect.sleep(paymentStatusRefreshDelay(budget.reads));

    if (pageIsHidden()) continue;
    budget.reads += 1;

    const refreshed = yield* Effect.tryPromise({
      try: (signal) => observePayment(gateway, current, signal),
      catch: () => new EnrollmentInteractionFailed(),
    }).pipe(Effect.option);

    if (Option.isSome(refreshed) && matchesPayment(current, refreshed.value)) {
      current = submissionFlow(refreshed.value, current.billingEmail, current.prepared);
      yield* Effect.sync(() => publish(current));
    }
  }

  return isAwaitingPaymentStatus(current.value);
});

const matchesPayment = (current: PaymentSubmissionFlowState, next: PaymentSubmission): boolean =>
  next.enrollmentId === current.value.enrollmentId &&
  (current.value.status !== "payment-pending" ||
    (next.status === "payment-pending" &&
      next.billingAttempt.id === current.value.billingAttempt.id));

const observePayment = (
  gateway: EnrollmentGateway,
  current: PaymentSubmissionFlowState,
  signal: AbortSignal
): Promise<PaymentSubmission> =>
  current.value.status === "payment-pending"
    ? gateway.observeBillingAttempt(
        current.value.enrollmentId,
        current.value.billingAttempt.id,
        signal
      )
    : gateway.continue(current.value.enrollmentId, current.billingEmail, signal);

const canResumeEnrollment = (value: Enrollment): boolean =>
  value.status === "creating" || value.status === "verifying" || value.status === "available";

const preparedReadIsInconclusive = (
  value: Enrollment,
  previous: Enrollment,
  uncertain: boolean
): boolean => value.status === "prepared" && (uncertain || previous.status !== "prepared");

const recoverEnrollment = Effect.fn(function* (
  gateway: EnrollmentGateway,
  current: Data.TaggedEnum.Value<PaymentFlowState, "Enrollment">,
  uncertain: boolean
) {
  const value = yield* Effect.tryPromise({
    try: (signal) => gateway.status(current.value.enrollmentId, signal),
    catch: () => new EnrollmentInteractionFailed(),
  });

  if (value.enrollmentId !== current.value.enrollmentId) {
    return yield* new EnrollmentInteractionFailed();
  }

  if (preparedReadIsInconclusive(value, current.value, uncertain)) {
    return yield* new EnrollmentInteractionFailed();
  }

  if (!canResumeEnrollment(value)) {
    return enrollmentFlow(value);
  }

  const resumed = yield* Effect.tryPromise({
    try: (signal) => gateway.resume(value.enrollmentId, signal),
    catch: () => new EnrollmentInteractionFailed(),
  });

  if (Option.isNone(resumed) || resumed.value.submission.enrollmentId !== value.enrollmentId) {
    return yield* new EnrollmentInteractionFailed();
  }

  return submissionFlow(
    resumed.value.submission,
    resumed.value.billingEmail,
    current.value.status === "prepared" ? Option.some(current.value) : Option.none()
  );
});

const refreshPaymentFlow = (
  gateway: EnrollmentGateway,
  current: PaymentFlowState,
  uncertain: boolean
): Effect.Effect<PaymentFlowState, EnrollmentInteractionFailed> => {
  if (Predicate.isTagged(current, "Enrollment")) {
    return recoverEnrollment(gateway, current, uncertain);
  }

  return Effect.tryPromise({
    try: (signal) => observePayment(gateway, current, signal),
    catch: () => new EnrollmentInteractionFailed(),
  }).pipe(
    Effect.flatMap((value) =>
      matchesPayment(current, value)
        ? Effect.succeed(submissionFlow(value, current.billingEmail, current.prepared))
        : Effect.fail(new EnrollmentInteractionFailed())
    )
  );
};

const submitPaymentFlow = (
  gateway: EnrollmentGateway,
  input: Readonly<{
    prepared: PreparedEnrollment;
    email: string;
    fields: Option.Option<PaymentFields>;
  }>
): Effect.Effect<PaymentFlowState, EnrollmentInteractionFailed> =>
  Effect.tryPromise({
    try: (signal) =>
      gateway.submit(input.prepared, input.email, {
        fields: input.fields,
        signal: Option.some(signal),
      }),
    catch: () => new EnrollmentInteractionFailed(),
  }).pipe(
    Effect.flatMap((submission) =>
      submission.enrollmentId === input.prepared.enrollmentId
        ? Effect.succeed(submissionFlow(submission, input.email, Option.some(input.prepared)))
        : Effect.fail(new EnrollmentInteractionFailed())
    )
  );

type Work = Effect.Effect<PaymentFlowState, EnrollmentInteractionFailed>;

export type PaymentFlowView = Data.TaggedEnum<{
  Enrollment: Readonly<{ value: Enrollment }>;
  PaymentSubmission: Readonly<{ value: PaymentSubmission; canReplaceCard: boolean }>;
}>;

export const PaymentFlowView = Data.taggedEnum<PaymentFlowView>();

export type PaymentSubmissionView = Data.TaggedEnum.Value<PaymentFlowView, "PaymentSubmission">;

export type EnrollmentInteraction = Readonly<{
  selectedId: Option.Option<PriceId>;
  checkoutPrice: Option.Option<SubscriptionOffer>;
  method: EnrollmentMethod;
  checkout: boolean;
  enabledMethods: ReadonlyArray<EnrollmentMethod>;
  methodsWaiting: boolean;
  methodsFailed: boolean;
  enrollment: Option.Option<PaymentFlowView>;
  busy: boolean;
  failed: boolean;
  needsRecovery: boolean;
  awaitingObservation: boolean;
  disabled: boolean;
  canContinue: boolean;
  updateOffers: (offers: SubscriptionOffers) => void;
  selectPrice: (id: PriceId) => void;
  selectMethod: (method: EnrollmentMethod) => void;
  changeSelection: () => boolean;
  continueToPayment: () => void;
  prepare: (replaceFailedSource?: boolean) => void;
  submit: (email: string, fields?: PaymentFields) => void;
  refresh: () => void;
  refreshMethods: () => void;
  submittedDaviplata: (email: string, submission: PaymentSubmission) => void;
  uncertainDaviplata: () => void;
  mount: () => () => void;
}>;

type Owner = {
  get: Atom.AtomContext;
  gateway: Option.Option<EnrollmentGateway>;
  offers: SubscriptionOffers;
  authorizationLock: Atom.Atom<boolean>;
  availability: ReturnType<typeof enrollmentAvailability>;
  command: ReturnType<typeof createEnrollmentCommand<void, never>>;
  observation: Atom.AtomResultFn<Effect.Effect<void>, void, never>;
  active: boolean;
  generation: number;
  selectedId: Option.Option<PriceId>;
  method: EnrollmentMethod;
  checkout: boolean;
  replaceFailedSource: boolean;
  flow: Option.Option<PaymentFlowState>;
  admittedPrice: Option.Option<SubscriptionOffer>;
  busy: boolean;
  failed: boolean;
  uncertain: boolean;
  budget: { reads: number };
  awaitingObservation: boolean;
};

const enrollmentAvailability = Atom.family((gateway: Option.Option<EnrollmentGateway>) =>
  Atom.make(
    Option.match(gateway, {
      onNone: () => Effect.fail(new EnrollmentInteractionFailed()),
      onSome: (available) =>
        Effect.tryPromise({
          try: (signal) => available.availability(signal),
          catch: () => new EnrollmentInteractionFailed(),
        }),
    })
  )
);

const notify = (owner: Owner): void => {
  if (owner.active) owner.get.setSelf(present(owner));
};

const paymentLocked = (flow: PaymentFlowState): boolean =>
  Predicate.isTagged(flow, "Enrollment")
    ? flow.value.status === "creating" ||
      flow.value.status === "verifying" ||
      flow.value.status === "available"
    : isAwaitingPaymentStatus(flow.value) ||
      (flow.value.status === "payment-pending" && flow.value.billingAttempt.status === "succeeded");

const selectionLocked = (owner: Owner): boolean =>
  owner.busy ||
  owner.uncertain ||
  owner.get.once(owner.authorizationLock) ||
  Option.exists(owner.flow, paymentLocked);

const stop = (owner: Owner): void => {
  owner.generation += 1;
  owner.command.clear();
  owner.get.set(owner.command.atom, Atom.Interrupt);
  owner.get.set(owner.observation, Atom.Interrupt);
  owner.busy = false;
};

const dispose = (owner: Owner): void => {
  owner.active = false;
  stop(owner);
  owner.flow = Option.none();
  owner.admittedPrice = Option.none();
  owner.uncertain = false;
};

const reset = (owner: Owner): void => {
  stop(owner);
  owner.flow = Option.none();
  owner.admittedPrice = Option.none();
  owner.failed = false;
  owner.uncertain = false;
  owner.budget.reads = 0;
  owner.awaitingObservation = false;
};

const publish = (owner: Owner, generation: number, flow: PaymentFlowState): void => {
  if (!owner.active || owner.generation !== generation) return;
  owner.flow = Option.some(flow);

  if (!Predicate.isTagged(flow, "PaymentSubmission") || !isAwaitingPaymentStatus(flow.value)) {
    owner.awaitingObservation = false;
  }

  notify(owner);
};

const observe = (owner: Owner, generation: number, flow: PaymentFlowState): void => {
  if (!Predicate.isTagged(flow, "PaymentSubmission") || !isAwaitingPaymentStatus(flow.value)) {
    return;
  }

  Option.map(owner.gateway, (gateway) =>
    owner.get.set(
      owner.observation,
      refreshPaymentUntilTerminal(gateway, flow, {
        publish: (value) => publish(owner, generation, value),
        budget: owner.budget,
      }).pipe(
        Effect.tap((exhausted) =>
          Effect.sync(() => {
            if (!owner.active || owner.generation !== generation) return;
            owner.awaitingObservation = exhausted;
            notify(owner);
          })
        ),
        Effect.asVoid
      )
    )
  );
};

const run = (owner: Owner, work: (gateway: EnrollmentGateway) => Work, mutation = false): void => {
  if (!owner.active || owner.busy || Option.isNone(owner.gateway)) return;
  stop(owner);
  const generation = owner.generation;
  owner.busy = true;
  owner.failed = false;
  notify(owner);
  owner.command.offer(
    work(owner.gateway.value).pipe(
      Effect.tap((flow) =>
        Effect.sync(() => {
          if (!owner.active || owner.generation !== generation) return;
          owner.uncertain = false;
          publish(owner, generation, flow);
          observe(owner, generation, flow);
        })
      ),
      Effect.catchCause(() =>
        Effect.sync(() => {
          if (!owner.active || owner.generation !== generation) return;
          owner.failed = true;
          owner.uncertain ||= mutation;
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (!owner.active || owner.generation !== generation) return;
          owner.busy = false;
          notify(owner);
        })
      ),
      Effect.asVoid
    )
  );
  owner.get.set(owner.command.atom, undefined);
};

const selectPrice = (owner: Owner, id: PriceId): void => {
  if (!owner.active || selectionLocked(owner) || !owner.offers.some((offer) => offer.id === id)) {
    return;
  }

  reset(owner);
  owner.selectedId = Option.some(id);
  notify(owner);
};

const selectMethod = (owner: Owner, method: EnrollmentMethod): void => {
  if (!owner.active || selectionLocked(owner) || method === owner.method) return;
  const availability = owner.get.once(owner.availability);

  if (
    !Predicate.isTagged(availability, "Success") ||
    !present(owner).enabledMethods.includes(method)
  ) {
    return;
  }

  reset(owner);
  owner.method = method;
  owner.replaceFailedSource = true;
  notify(owner);
};

const prepare = (owner: Owner, replacing: boolean): void => {
  if (!owner.active || !present(owner).canContinue || Option.isNone(owner.selectedId)) return;
  const priceId = owner.selectedId.value;
  owner.checkout = true;
  owner.flow = Option.none();
  owner.admittedPrice = Option.fromNullishOr(owner.offers.find((offer) => offer.id === priceId));
  owner.budget.reads = 0;
  owner.awaitingObservation = false;
  run(owner, (gateway) =>
    preparePaymentFlow(gateway, priceId, {
      method: owner.method,
      replaceFailedSource: replacing,
    })
  );
};

const fieldsMatchMethod = (prepared: PreparedEnrollment, fields?: PaymentFields): boolean => {
  if (prepared.paymentSourceMode === "reuse") return true;

  if (fields === undefined) return false;

  if (prepared.method === "card") return !("method" in fields);

  return "method" in fields && fields.method === prepared.method;
};

const canAdmitSubmission = (owner: Owner): boolean =>
  owner.active && Option.isSome(owner.gateway) && !selectionLocked(owner);

const submit = (owner: Owner, email: string, fields?: PaymentFields): void => {
  if (!canAdmitSubmission(owner) || Option.isNone(owner.flow)) {
    clearNequiPhone(fields);

    return;
  }

  const current = owner.flow.value;

  if (!Predicate.isTagged(current, "Enrollment") || current.value.status !== "prepared") {
    clearNequiPhone(fields);

    return;
  }

  const prepared = current.value;

  if (
    !Schema.is(BillingEmail)(email) ||
    !fieldsMatchMethod(prepared, fields) ||
    DateTime.nowUnsafe().epochMilliseconds >= prepared.expiresAt.epochMilliseconds
  ) {
    clearNequiPhone(fields);
    owner.failed = true;
    notify(owner);

    return;
  }

  run(
    owner,
    (gateway) =>
      submitPaymentFlow(gateway, {
        prepared,
        email,
        fields: Option.fromNullishOr(fields),
      }),
    true
  );
};

const refresh = (owner: Owner): void => {
  if (Option.isNone(owner.flow)) return;
  const current = owner.flow.value;
  run(owner, (gateway) => refreshPaymentFlow(gateway, current, owner.uncertain));
};

const submittedDaviplata = (owner: Owner, email: string, submission: PaymentSubmission): void => {
  if (!owner.active || owner.busy || Option.isNone(owner.flow)) return;
  const current = owner.flow.value;

  if (
    !Predicate.isTagged(current, "Enrollment") ||
    current.value.status !== "prepared" ||
    current.value.method !== "daviplata" ||
    current.value.enrollmentId !== submission.enrollmentId
  ) {
    return;
  }

  const prepared = current.value;
  run(owner, () => Effect.succeed(submissionFlow(submission, email, Option.some(prepared))));
};

const viewFlow = (flow: PaymentFlowState): PaymentFlowView =>
  Predicate.isTagged(flow, "Enrollment")
    ? flow
    : PaymentFlowView.PaymentSubmission({
        value: flow.value,
        canReplaceCard: Option.exists(flow.prepared, (prepared) => prepared.method === "card"),
      });

const reviewedPrice = (flow: PaymentFlowState): Option.Option<SubscriptionOffer> => {
  if (Predicate.isTagged(flow, "PaymentSubmission")) {
    return Option.map(flow.prepared, (prepared) => prepared.price);
  }

  return flow.value.status === "prepared" ? Option.some(flow.value.price) : Option.none();
};

const changeSelection = (owner: Owner): boolean => {
  if (!owner.active || selectionLocked(owner)) return false;
  reset(owner);
  owner.checkout = false;
  notify(owner);

  return true;
};

const uncertainDaviplata = (owner: Owner, generation: number): void => {
  if (owner.active && owner.generation === generation && owner.method === "daviplata") {
    owner.uncertain = true;
    notify(owner);
  }
};

const present = (owner: Owner): EnrollmentInteraction => {
  const generation = owner.generation;
  const availability = owner.get.once(owner.availability);
  const selected = owner.offers.find((offer) => Option.contains(owner.selectedId, offer.id));
  const selectedMethods = new Set(selected?.paymentMethods);

  const enabledMethods = Predicate.isTagged(availability, "Success")
    ? availability.value.enabledMethods.filter(
        (method) => selected === undefined || selectedMethods.has(method)
      )
    : [];

  const disabled = selectionLocked(owner);
  const canContinue = !disabled && selected !== undefined && enabledMethods.includes(owner.method);

  return {
    selectedId: owner.selectedId,
    checkoutPrice: owner.flow.pipe(
      Option.flatMap(reviewedPrice),
      Option.orElse(() => owner.admittedPrice)
    ),
    method: owner.method,
    checkout: owner.checkout,
    enabledMethods,
    methodsWaiting: availability.waiting,
    methodsFailed: AsyncResult.isFailure(availability),
    enrollment: Option.map(owner.flow, viewFlow),
    busy: owner.busy,
    failed: owner.failed,
    needsRecovery: owner.uncertain,
    awaitingObservation: owner.awaitingObservation,
    disabled,
    canContinue,
    updateOffers: (offers): void => {
      owner.offers = offers;
    },
    selectPrice: (id) => selectPrice(owner, id),
    selectMethod: (method) => selectMethod(owner, method),
    changeSelection: () => changeSelection(owner),
    continueToPayment: (): void => {
      if (present(owner).canContinue) prepare(owner, owner.replaceFailedSource);
    },
    prepare: (replacing = false) => prepare(owner, replacing),
    submit: (email, fields): void => {
      if (owner.generation === generation) submit(owner, email, fields);
      else clearNequiPhone(fields);
    },
    refresh: () => refresh(owner),
    refreshMethods: (): void => {
      if (owner.active) owner.get.refresh(owner.availability);
    },
    uncertainDaviplata: () => uncertainDaviplata(owner, generation),
    submittedDaviplata: (email, submission): void => {
      if (owner.generation === generation) submittedDaviplata(owner, email, submission);
    },
    mount: () => {
      owner.active = true;
      notify(owner);

      return () => dispose(owner);
    },
  };
};

export const createEnrollmentInteraction = (
  input: Readonly<{
    gateway: Option.Option<EnrollmentGateway>;
    offers: SubscriptionOffers;
    authorizationLock: Atom.Atom<boolean>;
  }>
): Atom.Atom<EnrollmentInteraction> =>
  Atom.make((get) => {
    const owner: Owner = {
      ...input,
      get,
      availability: enrollmentAvailability(input.gateway),
      command: createEnrollmentCommand<void, never>(),
      observation: Atom.fn<Effect.Effect<void>>()((work) => work),
      active: false,
      generation: 0,
      selectedId: Option.none(),
      method: "card",
      checkout: false,
      replaceFailedSource: false,
      flow: Option.none(),
      admittedPrice: Option.none(),
      busy: false,
      failed: false,
      uncertain: false,
      budget: { reads: 0 },
      awaitingObservation: false,
    };

    get.mount(owner.command.atom);
    get.mount(owner.observation);
    get.subscribe(owner.availability, () => notify(owner));
    get.subscribe(owner.authorizationLock, () => notify(owner));
    get.addFinalizer(() => dispose(owner));

    return present(owner);
  });
