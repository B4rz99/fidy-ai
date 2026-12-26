import { Context, DateTime, Effect, Layer, Option, Predicate } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import { type LedgerClient, makeLedgerClient } from "@/session/ledger-client";
import { WebSessionOwner, isUnauthenticatedError, sessionAtom, signedIn } from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { retryLimited } from "@/transport/limits";
import { draftMoney, groupAmount } from "./amount";
import {
  Confirmed,
  type Detail,
  type Draft,
  type DraftChanges,
  Editing,
  MissingAmount,
  type QuickRecordState,
  emptyDraft,
} from "./contract";
import { dayAt, phoneTimeZone, startOfDay } from "./day";
import { PendingRecordings, newRetryKey } from "./pending";
import { latestFailed } from "./presentation";
import { quickRecordAtom } from "./state";

type Deps = Readonly<{
  owner: WebSessionOwner["Service"];
  client: LedgerClient;
  recordings: PendingRecordings["Service"];
}>;

type Registry = AtomRegistry.AtomRegistry;

const isSignedOut = (registry: Registry): boolean =>
  Predicate.isTagged(registry.get(sessionAtom), "SignedOut");

const editDraft = Effect.fn("QuickRecordModel.edit")(function* (deps: Deps, changes: DraftChanges) {
  const registry = yield* deps.owner.registry;

  if (isSignedOut(registry)) return;

  yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, ({ draft }) => {
    const next = { ...draft, ...changes };

    return { draft: { ...next, amount: groupAmount(next.amount) }, progress: Editing.make({}) };
  });
});

const loadCategories = Effect.fn("QuickRecordModel.loadCategories")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  if (Option.isNone(signedIn(registry))) return;

  if (registry.get(quickRecordAtom).categories.length > 0) return;

  yield* retryLimited(deps.client.categories.listCategories()).pipe(
    Effect.flatMap(({ data: categories }) =>
      deps.owner.writeIfCurrent(registry, quickRecordAtom, () => ({
        categories,
        categoriesFailed: false,
      }))
    ),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Categories were not read", failureDiagnostic(failure)).pipe(
        Effect.andThen(
          deps.owner.writeIfCurrent(registry, quickRecordAtom, ({ categories }) => ({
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

  yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, () => ({ opened: detail }));

  if (Option.contains(detail, "category")) yield* loadCategories(deps);
});

const occurredAt = (
  day: Draft["day"],
  { now, timeZone }: Readonly<{ now: DateTime.Utc; timeZone: string }>
): DateTime.Utc =>
  startOfDay({
    day: Option.getOrElse(day, () => dayAt({ instant: now, timeZone })),
    timeZone,
  }).pipe(DateTime.toUtc);

const recordDraft = Effect.fn("QuickRecordModel.record")(function* (deps: Deps) {
  const retryKey = yield* newRetryKey;
  const now = yield* DateTime.now;
  const registry = yield* deps.owner.registry;
  const { draft, progress } = registry.get(quickRecordAtom);

  if (isSignedOut(registry) || Predicate.isTagged(progress, "Confirmed")) return;

  if (Option.isNone(draftMoney(draft))) {
    return yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, () => ({
      progress: MissingAmount.make({}),
    }));
  }

  yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, () => ({
    draft: emptyDraft,
    opened: Option.none(),
    progress: Confirmed.make({}),
  }));

  const timeZone = Option.match(signedIn(registry), {
    onNone: phoneTimeZone,
    onSome: (user) => user.timeZone,
  });

  yield* deps.recordings.submit(registry, {
    retryKey,
    occurredAt: occurredAt(draft.day, { now, timeZone }),
    draft,
    status: "Sending",
  });
});

const retryLatest = Effect.fn("QuickRecordModel.retry")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  yield* Option.match(latestFailed(registry.get(quickRecordAtom)), {
    onNone: () => Effect.void,
    onSome: (recording) => deps.recordings.submit(registry, recording),
  });
});

const hideFailure = Effect.fn("QuickRecordModel.hideFailure")(function* (
  deps: Deps,
  retryKey: string
) {
  const registry = yield* deps.owner.registry;

  yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, ({ pending, hiddenFailures }) =>
    pending.some((each) => each.retryKey === retryKey && each.status === "Failed")
      ? { hiddenFailures: [...hiddenFailures, retryKey] }
      : {}
  );
});

const revealFailures = Effect.fn("QuickRecordModel.revealFailures")(function* (deps: Deps) {
  const registry = yield* deps.owner.registry;

  yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, () => ({ hiddenFailures: [] }));
});

export class QuickRecordModel extends Context.Service<
  QuickRecordModel,
  {
    readonly state: Effect.Effect<QuickRecordState>;
    readonly edit: (changes: DraftChanges) => Effect.Effect<void>;
    readonly openDetail: (detail: Option.Option<Detail>) => Effect.Effect<void>;
    readonly record: Effect.Effect<void>;
    readonly retry: Effect.Effect<void>;
    readonly hideFailure: (retryKey: string) => Effect.Effect<void>;
    readonly revealFailures: Effect.Effect<void>;
    readonly resume: Effect.Effect<void>;
    readonly loadCategories: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/quick-record/model/QuickRecordModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const recordings = yield* PendingRecordings;
    const deps: Deps = { owner, client: yield* makeLedgerClient, recordings };

    return QuickRecordModel.of({
      state: owner.registry.pipe(
        Effect.map((registry) => registry.get(quickRecordAtom)),
        Effect.withSpan("QuickRecordModel.state")
      ),
      edit: (changes) => editDraft(deps, changes),
      openDetail: (detail) => openDetail(deps, detail),
      record: recordDraft(deps),
      retry: retryLatest(deps),
      hideFailure: (retryKey) => hideFailure(deps, retryKey),
      revealFailures: revealFailures(deps),
      resume: recordings.resume,
      loadCategories: loadCategories(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(PendingRecordings.layer)
  );
}
