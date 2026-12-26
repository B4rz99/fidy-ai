import { Context, DateTime, Effect, Layer, Option, Predicate } from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { DashboardModel } from "@/features/dashboard/model";
import { type LedgerClient, makeLedgerClient } from "@/session/ledger-client";
import {
  WebSessionOwner,
  isUnauthenticatedError,
  isUserUnavailable,
  signedIn,
} from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { retryLimited } from "@/transport/limits";
import { draftMoney, groupAmount, signedAmount } from "./amount";
import {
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

export const quickRecordAtom = Atom.make<QuickRecordState>({
  draft: emptyDraft,
  progress: Editing.make({}),
  categories: [],
}).pipe(Atom.keepAlive);

type Deps = Readonly<{
  owner: WebSessionOwner["Service"];
  client: LedgerClient;
  reload: Effect.Effect<void>;
}>;

type Registry = AtomRegistry.AtomRegistry;

const change = (
  { owner }: Deps,
  registry: Registry,
  update: (state: QuickRecordState) => Partial<QuickRecordState>
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const state = registry.get(quickRecordAtom);

    return owner.writeIfCurrent(registry, quickRecordAtom, { ...state, ...update(state) });
  });

const isRecording = (registry: Registry): boolean =>
  Predicate.isTagged(registry.get(quickRecordAtom).progress, "Recording");

const editDraft = Effect.fn("QuickRecordModel.edit")(function* (deps: Deps, changes: DraftChanges) {
  const registry = yield* deps.owner.registry;

  if (isRecording(registry)) return;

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

const isRefusal = (failure: unknown): boolean =>
  ["NotFound", "ValidationFailed", "ResourceLimited", "BearerMissing"].some((tag) =>
    Predicate.isTagged(failure, tag)
  );

const send = (
  deps: Deps,
  registry: Registry,
  payload: Parameters<LedgerClient["transactions"]["createTransaction"]>[0]["payload"]
): Effect.Effect<void> => {
  const finish = (progress: Progress): Effect.Effect<void> =>
    change(deps, registry, () => ({ progress }));

  return retryLimited(deps.client.transactions.createTransaction({ payload })).pipe(
    Effect.flatMap(({ data }) =>
      change(deps, registry, ({ draft }) => ({
        draft: emptyDraft,
        progress: Recorded.make({ id: data.id, amount: signedAmount(draft) }),
      }))
    ),
    Effect.onInterrupt(() => finish(Uncertain.make({}))),
    Effect.andThen(deps.reload),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Transaction was not recorded", failureDiagnostic(failure)).pipe(
        Effect.andThen(finish(isRefusal(failure) ? Refused.make({}) : Uncertain.make({})))
      )
    )
  );
};

const recordDraft = Effect.fn("QuickRecordModel.record")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  if (isRecording(registry)) return;

  const { draft } = registry.get(quickRecordAtom);
  const money = draftMoney(draft);

  if (Option.isNone(money)) {
    return yield* change(deps, registry, () => ({ progress: MissingAmount.make({}) }));
  }

  yield* change(deps, registry, () => ({ progress: Recording.make({}) }));

  if (isUserUnavailable(registry)) yield* deps.owner.state;

  const user = signedIn(registry);

  if (Option.isNone(user)) {
    return yield* change(deps, registry, () => ({ progress: Refused.make({}) }));
  }

  yield* send(deps, registry, {
    money: money.value,
    direction: draft.direction,
    occurredAt: yield* occurredAt(draft.day, user.value.timeZone),
    categoryId: draft.category,
    counterparty: written(draft.counterparty),
    notes: written(draft.notes),
  });
});

const loadCategories = Effect.fn("QuickRecordModel.loadCategories")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  if (Option.isNone(signedIn(registry))) return;

  if (registry.get(quickRecordAtom).categories.length > 0) return;

  yield* retryLimited(deps.client.categories.listCategories()).pipe(
    Effect.flatMap(({ data: categories }) => change(deps, registry, () => ({ categories }))),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Categories were not read", failureDiagnostic(failure))
    )
  );
});

export class QuickRecordModel extends Context.Service<
  QuickRecordModel,
  {
    readonly state: Effect.Effect<QuickRecordState>;
    readonly edit: (changes: DraftChanges) => Effect.Effect<void>;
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
      record: recordDraft(deps),
      loadCategories: loadCategories(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
