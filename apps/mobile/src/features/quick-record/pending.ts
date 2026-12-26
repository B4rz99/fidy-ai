import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  FiberMap,
  Layer,
  Option,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { DashboardModel } from "@/features/dashboard/model";
import { SessionFailure } from "@/session/contract";
import { BearerCustody } from "@/session/custody";
import { type LedgerClient, makeLedgerClient } from "@/session/ledger-client";
import {
  WebSessionOwner,
  isUnauthenticatedError,
  isUserUnavailable,
  signedIn,
} from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { RetryKey } from "@/transport/http";
import { draftMoney } from "./amount";
import { type Draft, PendingRecording } from "./contract";
import { dayAt, startOfDay } from "./day";
import { quickRecordAtom } from "./state";

type Registry = AtomRegistry.AtomRegistry;

type Deps = Readonly<{
  owner: WebSessionOwner["Service"];
  custody: BearerCustody["Service"];
  client: LedgerClient;
  reload: Effect.Effect<void>;
  sending: FiberMap.FiberMap<string>;
}>;

const restoredAtom = Atom.make(false).pipe(Atom.keepAlive);

const Entry = Schema.fromJsonString(PendingRecording);

const decodeEntry = Schema.decodeUnknownOption(Entry);

const restore = ({ owner, custody }: Deps, registry: Registry): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (registry.get(restoredAtom)) return;

    const stored = yield* custody.outbox;

    if (Option.isNone(stored)) return;

    const recordings = Arr.getSomes(stored.value.map((entry) => decodeEntry(entry)));

    if (recordings.length < stored.value.length) {
      yield* Effect.logError("A pending recording could not be read");
    }

    yield* owner.writeIfCurrent(registry, quickRecordAtom, ({ pending }) => ({
      pending: [...recordings, ...pending],
    }));
    yield* owner.writeIfCurrent(registry, restoredAtom, true);
  });

const store = (deps: Deps, registry: Registry): Effect.Effect<void> =>
  deps.owner
    .whileCurrent(
      registry,
      Effect.gen(function* () {
        yield* restore(deps, registry);

        if (!registry.get(restoredAtom)) return;

        const { pending } = registry.get(quickRecordAtom);

        yield* Effect.flatMap(
          Effect.forEach(pending, (recording) => Schema.encodeEffect(Entry)(recording)),
          deps.custody.writeOutbox
        );
      })
    )
    .pipe(
      Effect.catch((failure) =>
        Effect.logWarning("The pending recordings were not stored", failureDiagnostic(failure))
      ),
      Effect.uninterruptible
    );

const written = (text: string): Option.Option<string> =>
  Option.liftPredicate(text.trim(), (trimmed) => trimmed !== "");

type Create = LedgerClient["transactions"]["createTransaction"];

type CreateFailure = Effect.Error<ReturnType<Create>>;

const finalFailures: ReadonlyArray<string> = [
  "BearerMissing",
  "ConsentRequired",
  "NotFound",
  "PaywallRequired",
  "QuotaExhausted",
  "ScopeMissing",
  "Unauthenticated",
  "UserActionRequired",
  "ValidationFailed",
] satisfies ReadonlyArray<CreateFailure["_tag"]>;

const occurredAt = (
  day: Draft["day"],
  { recordedAt, timeZone }: Readonly<{ recordedAt: DateTime.Utc; timeZone: string }>
): DateTime.Utc =>
  startOfDay({
    day: Option.getOrElse(day, () => dayAt({ instant: recordedAt, timeZone })),
    timeZone,
  }).pipe(DateTime.toUtc);

const attempt = Effect.fnUntraced(function* (
  { owner, client }: Deps,
  registry: Registry,
  { retryKey, recordedAt, draft }: PendingRecording
) {
  const isCurrent = Effect.map(owner.registry, (current) => current === registry);

  if (!(yield* isCurrent)) return false;

  if (Option.isNone(signedIn(registry))) yield* owner.state;

  if (!(yield* isCurrent)) return false;

  if (isUserUnavailable(registry)) return yield* SessionFailure.make({ reason: "Unavailable" });

  const known = Option.all({ user: signedIn(registry), money: draftMoney(draft) });

  if (Option.isNone(known)) return false;

  const { money, user } = known.value;

  yield* client.transactions
    .createTransaction({
      payload: {
        money,
        direction: draft.direction,
        occurredAt: occurredAt(draft.day, { recordedAt, timeZone: user.timeZone }),
        categoryId: draft.category,
        counterparty: written(draft.counterparty),
        notes: written(draft.notes),
      },
    })
    .pipe(Effect.provideService(RetryKey, Option.some(retryKey)));

  return true;
});

const retries = 3;

const markFailed = (
  deps: Deps,
  registry: Registry,
  { retryKey }: PendingRecording
): Effect.Effect<void> =>
  deps.owner
    .writeIfCurrent(registry, quickRecordAtom, ({ pending }) => ({
      pending: pending.map((each) =>
        each.retryKey === retryKey ? { ...each, status: "Failed" } : each
      ),
    }))
    .pipe(Effect.andThen(store(deps, registry)));

const forget = (
  deps: Deps,
  registry: Registry,
  { retryKey }: PendingRecording
): Effect.Effect<void> =>
  deps.owner
    .writeIfCurrent(registry, quickRecordAtom, ({ pending }) => ({
      pending: pending.filter((each) => each.retryKey !== retryKey),
    }))
    .pipe(Effect.andThen(store(deps, registry)));

const send = (deps: Deps, registry: Registry, recording: PendingRecording): Effect.Effect<void> =>
  attempt(deps, registry, recording).pipe(
    Effect.retry({
      while: ({ _tag }) => !finalFailures.includes(_tag),
      schedule: Schedule.exponential("1 second"),
      times: retries,
    }),
    Effect.flatMap((recorded) =>
      recorded ? Effect.andThen(forget(deps, registry, recording), deps.reload) : Effect.void
    ),
    Effect.catchTag("BearerMissing", () => Effect.void),
    Effect.catchIf(isUnauthenticatedError, () => Effect.asVoid(deps.owner.endIfCurrent(registry))),
    Effect.catch((failure) =>
      Effect.logWarning("The Transaction was not recorded", failureDiagnostic(failure)).pipe(
        Effect.andThen(markFailed(deps, registry, recording))
      )
    ),
    Effect.withSpan("PendingRecordings.send")
  );

const resumeWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* deps.owner.whileCurrent(registry, restore(deps, registry));

    if ((yield* deps.owner.registry) !== registry) return;

    yield* Effect.forEach(
      registry.get(quickRecordAtom).pending.filter(({ status }) => status === "Sending"),
      (recording) =>
        FiberMap.run(deps.sending, recording.retryKey, send(deps, registry, recording), {
          onlyIfMissing: true,
        }),
      { discard: true }
    );
  }).pipe(Effect.withSpan("PendingRecordings.resume"));

const submitWith = (deps: Deps): PendingRecordings["Service"]["submit"] =>
  Effect.fn("PendingRecordings.submit")(function* (registry, recording) {
    yield* deps.owner.writeIfCurrent(registry, quickRecordAtom, ({ pending, confirmations }) => ({
      confirmations: confirmations + 1,
      pending: [
        ...pending.filter(({ retryKey }) => retryKey !== recording.retryKey),
        { ...recording, status: "Sending" },
      ],
    }));
    yield* store(deps, registry);
    yield* FiberMap.run(deps.sending, recording.retryKey, send(deps, registry, recording));
  });

export class PendingRecordings extends Context.Service<
  PendingRecordings,
  {
    readonly submit: (registry: Registry, recording: PendingRecording) => Effect.Effect<void>;
    readonly resume: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/quick-record/pending/PendingRecordings") {
  static readonly make = Effect.gen(function* () {
    const deps: Deps = {
      owner: yield* WebSessionOwner,
      custody: yield* BearerCustody,
      client: yield* makeLedgerClient,
      reload: (yield* DashboardModel).reload,
      sending: yield* FiberMap.make<string>(),
    };

    const resume = resumeWith(deps);

    yield* deps.owner.registries.pipe(
      Stream.runForEach(() => resume),
      Effect.forkScoped
    );

    return PendingRecordings.of({ submit: submitWith(deps), resume });
  });

  static readonly layer = Layer.effect(this, this.make);
}
