import { Clock, Context, DateTime, Effect, Layer, Option, Predicate, Random } from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import type { TransactionId } from "@fidy/server/client";
import { DashboardModel } from "@/features/dashboard/model";
import { type LedgerClient, makeLedgerClient } from "@/session/ledger-client";
import {
  WebSessionOwner,
  isUnauthenticatedError,
  isUserUnavailable,
  sessionAtom,
  signedIn,
} from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { RetryKey } from "@/transport/http";
import { retryLimited } from "@/transport/limits";
import { draftMoney, groupAmount } from "./amount";
import {
  type Detail,
  type Draft,
  type DraftChanges,
  Editing,
  MissingAmount,
  type Progress,
  type QuickRecordState,
  Recorded,
  Recording,
  Refused,
  Uncertain,
  emptyDraft,
} from "./contract";
import { dayAt, startOfDay } from "./day";

type Update = (state: QuickRecordState) => Partial<QuickRecordState>;

const nothingRecorded: QuickRecordState = {
  draft: emptyDraft,
  opened: Option.none(),
  progress: Editing.make({}),
  recorded: Option.none(),
  categories: [],
  categoriesFailed: false,
};

export const quickRecordAtom: Atom.Writable<QuickRecordState, Update> = Atom.writable(
  () => nothingRecorded,
  (context, update: Update) => {
    const state = context.get(quickRecordAtom);

    context.setSelf({ ...state, ...update(state) });
  }
).pipe(Atom.keepAlive);

export const confirmationElapsedAtom = Atom.family((_recorded: TransactionId) =>
  Atom.make(Effect.sleep("1 second")).pipe(Atom.keepAlive)
);

type Deps = Readonly<{
  owner: WebSessionOwner["Service"];
  client: LedgerClient;
  reload: Effect.Effect<void>;
}>;

type Registry = AtomRegistry.AtomRegistry;

const change = ({ owner }: Deps, registry: Registry, update: Update): Effect.Effect<void> =>
  owner.writeIfCurrent(registry, quickRecordAtom, update);

const isRecording = (registry: Registry): boolean =>
  Predicate.isTagged(registry.get(quickRecordAtom).progress, "Recording");

const editDraft = Effect.fn("QuickRecordModel.edit")(function* (deps: Deps, changes: DraftChanges) {
  const registry = yield* deps.owner.registry;

  if (isRecording(registry) || Predicate.isTagged(registry.get(sessionAtom), "SignedOut")) return;

  yield* change(deps, registry, ({ draft }) => {
    const next = { ...draft, ...changes };

    return { draft: { ...next, amount: groupAmount(next.amount) }, progress: Editing.make({}) };
  });
});

const occurredAt = (day: Draft["day"], timeZone: string): Effect.Effect<DateTime.Utc> =>
  Effect.map(DateTime.now, (instant) =>
    startOfDay({ day: Option.getOrElse(day, () => dayAt({ instant, timeZone })), timeZone }).pipe(
      DateTime.toUtc
    )
  );

const written = (text: string): Option.Option<string> =>
  Option.liftPredicate(text.trim(), (trimmed) => trimmed !== "");

type Create = LedgerClient["transactions"]["createTransaction"];

type CreateFailure = Effect.Error<ReturnType<Create>>;

const refusals: ReadonlyArray<string> = [
  "BearerMissing",
  "ConsentRequired",
  "NotFound",
  "PaywallRequired",
  "QuotaExhausted",
  "ResourceLimited",
  "ScopeMissing",
  "UserActionRequired",
  "ValidationFailed",
] satisfies ReadonlyArray<CreateFailure["_tag"]>;

type Recordable = Readonly<{ payload: Parameters<Create>[0]["payload"]; retryKey: string }>;

const newRetryKey = Effect.zipWith(
  Clock.currentTimeMillis,
  Random.nextInt,
  (now, random) => `${now}_${random}`
);

const send = (
  deps: Deps,
  registry: Registry,
  { payload, retryKey }: Recordable
): Effect.Effect<void> => {
  const uncertain = Uncertain.make({ retryKey });

  const finish = (progress: Progress): Effect.Effect<void> =>
    change(deps, registry, () => ({ progress }));

  const whileSameSession = Effect.flatMap(deps.owner.registry, (current) =>
    current === registry
      ? Effect.asSome(deps.client.transactions.createTransaction({ payload }))
      : Effect.succeedNone
  );

  return retryLimited(whileSameSession).pipe(
    Effect.provideService(RetryKey, Option.some(retryKey)),
    Effect.map(Option.map(({ data }) => data)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: ({ id }) =>
          change(deps, registry, () => ({
            draft: emptyDraft,
            progress: Recorded.make({}),
            recorded: Option.some(id),
          })),
      })
    ),
    Effect.onInterrupt(() => finish(uncertain)),
    Effect.andThen(deps.reload),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Transaction was not recorded", failureDiagnostic(failure)).pipe(
        Effect.andThen(
          refusals.includes(failure._tag)
            ? finish(Refused.make({}))
            : Effect.andThen(finish(uncertain), deps.reload)
        )
      )
    )
  );
};

const loadCategories = Effect.fn("QuickRecordModel.loadCategories")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  if (Option.isNone(signedIn(registry))) return;

  if (registry.get(quickRecordAtom).categories.length > 0) return;

  yield* retryLimited(deps.client.categories.listCategories()).pipe(
    Effect.flatMap(({ data: categories }) =>
      change(deps, registry, () => ({ categories, categoriesFailed: false }))
    ),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Categories were not read", failureDiagnostic(failure)).pipe(
        Effect.andThen(
          change(deps, registry, ({ categories }) => ({
            categoriesFailed: categories.length === 0,
          }))
        )
      )
    )
  );
});

const openDetail = Effect.fn("QuickRecordModel.openDetail")(function* (
  deps: Deps,
  detail: Option.Option<Detail>
) {
  const registry = yield* deps.owner.registry;

  if (isRecording(registry)) return;

  yield* change(deps, registry, () => ({ opened: detail }));

  if (Option.contains(detail, "category")) yield* loadCategories(deps);
});

const recordDraft = Effect.fn("QuickRecordModel.record")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  const { draft, progress } = registry.get(quickRecordAtom);

  if (Predicate.isTagged(progress, "Recording") || Predicate.isTagged(progress, "Recorded")) return;

  const money = draftMoney(draft);

  if (Option.isNone(money)) {
    return yield* change(deps, registry, () => ({ progress: MissingAmount.make({}) }));
  }

  yield* change(deps, registry, () => ({
    opened: Option.none(),
    progress: Recording.make({}),
  }));

  if (isUserUnavailable(registry)) {
    yield* deps.owner.state.pipe(
      Effect.onInterrupt(() => change(deps, registry, () => ({ progress: Editing.make({}) })))
    );

    if ((yield* deps.owner.registry) !== registry) return;
  }

  const user = signedIn(registry);

  if (Option.isNone(user)) {
    return yield* change(deps, registry, () => ({ progress: Refused.make({}) }));
  }

  yield* send(deps, registry, {
    retryKey: Predicate.isTagged(progress, "Uncertain") ? progress.retryKey : yield* newRetryKey,
    payload: {
      money: money.value,
      direction: draft.direction,
      occurredAt: yield* occurredAt(draft.day, user.value.timeZone),
      categoryId: draft.category,
      counterparty: written(draft.counterparty),
      notes: written(draft.notes),
    },
  });
});

export class QuickRecordModel extends Context.Service<
  QuickRecordModel,
  {
    readonly state: Effect.Effect<QuickRecordState>;
    readonly edit: (changes: DraftChanges) => Effect.Effect<void>;
    readonly openDetail: (detail: Option.Option<Detail>) => Effect.Effect<void>;
    readonly record: Effect.Effect<void>;
    readonly loadCategories: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/quick-record/model/QuickRecordModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const { reload } = yield* DashboardModel;
    const deps: Deps = { owner, client: yield* makeLedgerClient, reload };

    return QuickRecordModel.of({
      state: owner.registry.pipe(
        Effect.map((registry) => registry.get(quickRecordAtom)),
        Effect.withSpan("QuickRecordModel.state")
      ),
      edit: (changes) => editDraft(deps, changes),
      openDetail: (detail) => openDetail(deps, detail),
      record: recordDraft(deps),
      loadCategories: loadCategories(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
