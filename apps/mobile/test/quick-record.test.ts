import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  type AppCommand,
  type AppServices,
  type AppState,
  Login,
  Logout,
  Open,
  State,
  runCommand,
} from "@/commands/catalog";
import { ChangePresence } from "@/features/app-lock/contract";
import { type FeedRow, RefreshDashboard } from "@/features/dashboard/contract";
import {
  Confirmed,
  EditDraft,
  Editing,
  HideFailure,
  MissingAmount,
  OpenDetail,
  type PendingRecording,
  RecordDraft,
  RetryRecording,
  emptyDraft,
} from "@/features/quick-record/contract";
import { latestFailed } from "@/features/quick-record/presentation";
import { SecureStorage } from "@/session/secure-storage";
import { requestDeadline } from "@/transport/http";
import { Inicio, Registrar } from "@/navigation/routes";
import { nativeHttpClient } from "@/runtime";
import { type SessionFailure, signedOut } from "@/session/contract";
import { type Observed, endOnServer, localApp, observedOnce, storedBearer } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import { heldUntil, lostAnswer, noAnswer, pairingProxy, unavailable } from "./pairing-proxy";

const transactionsPath = "/transactions";

const shortenedWait = 0.2;

const appOn = Effect.fn(function* (
  server: Parameters<typeof localApp>[0],
  kept: Layer.Layer<SecureStorage>
) {
  const inApp = yield* localApp(server, kept);
  const live = yield* Clock.Clock;
  const waits = yield* Queue.unbounded<Duration.Duration>();
  const deadline = Duration.fromInputUnsafe(requestDeadline);

  const impatient: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.equals(duration, deadline)
        ? live.sleep(duration)
        : Effect.andThen(
            live.sleep(Duration.times(duration, shortenedWait)),
            Effect.asVoid(Queue.offer(waits, duration))
          ),
  };

  const run = (command: AppCommand): Effect.Effect<AppState, SessionFailure> =>
    inApp<AppState, SessionFailure>(
      runCommand(command).pipe(
        Effect.provideService(Clock.Clock, Predicate.isTagged(command, "login") ? live : impatient)
      ) satisfies Effect.Effect<AppState, SessionFailure, AppServices>
    );

  const until = (reached: (state: Observed) => boolean): Effect.Effect<Observed> =>
    inApp(observedOnce(reached));

  const bearer = inApp(storedBearer).pipe(
    Effect.map((stored) => stored.pipe(Option.getOrThrow, Redacted.value))
  );

  return { run, until, bearer, waitsToRetry: Queue.take(waits) };
});

const recordingApp = Effect.gen(function* () {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);
  const memory = yield* SecureStorage.makeMemory;

  const openApp = appOn(
    { api: proxy.api, fixtures: server.fixtures },
    Layer.succeed(SecureStorage, memory)
  );

  const app = yield* openApp;

  yield* app.run(Login.make({ as: "alice" }));
  yield* app.run(Open.make({ route: Registrar.make({}) }));

  const outbox = memory.read.pipe(
    Effect.map(
      Option.match({
        onNone: (): ReadonlyArray<string> => [],
        onSome: (session) => session.outbox,
      })
    )
  );

  return { server, proxy, openApp, outbox, ...app };
});

const isSending = ({ status }: PendingRecording): boolean => status === "Sending";

const allFailed = ({ quickRecord }: Observed): boolean =>
  quickRecord.pending.every(({ status }) => status === "Failed");

const hasFailed = ({ quickRecord }: Observed): boolean =>
  quickRecord.pending.some(({ status }) => status === "Failed");

const limitedOnceReleased = (released: Deferred.Deferred<void>) => (): Effect.Effect<Response> =>
  Effect.as(
    Deferred.await(released),
    Response.json(
      { error: { code: "rate_limited", message: "Espera", retryAfterSeconds: 1 }, next: [] },
      { status: 429 }
    )
  );

const chooseTimeZone = Effect.fn(function* (api: string, bearer: string, timeZone: string) {
  const client = yield* HttpClient.HttpClient;

  yield* client
    .execute(
      HttpClientRequest.patch(new URL("/user/preferences", api)).pipe(
        HttpClientRequest.bearerToken(bearer),
        HttpClientRequest.bodyJsonUnsafe({ locale: "es-CO", timeZone })
      )
    )
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
});

const savedNotes = Effect.fn(function* (api: string, bearer: string) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.filterStatusOk,
    HttpClient.retryTransient({ schedule: Schedule.spaced("200 millis"), times: 5 })
  );

  const { data } = yield* client
    .execute(
      HttpClientRequest.get(new URL(transactionsPath, api)).pipe(
        HttpClientRequest.bearerToken(bearer)
      )
    )
    .pipe(
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(
          Schema.Struct({
            data: Schema.Array(Schema.Struct({ notes: Schema.NullOr(Schema.String) })),
          })
        )
      )
    );

  return data.map(({ notes }) => notes);
});

const history = ({ feed }: Pick<AppState, "feed">): ReadonlyArray<FeedRow> =>
  Predicate.isTagged(feed, "Ready") ? feed.rows : [];

const showsRows =
  (count: number) =>
  (state: Observed): boolean =>
    history(state).length === count && state.quickRecord.pending.length === 0;

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("recording a Transaction by hand", (it) => {
  it.effect("records every detail, stays on Registrar and clears the draft", () =>
    Effect.gen(function* () {
      const { server, run, until, outbox, bearer } = yield* recordingApp;

      const edited = yield* run(
        EditDraft.make({
          changes: {
            amount: "45000",
            day: Option.some("2026-12-20"),
            category: Option.some(categoryIds.restaurantes),
            counterparty: "Empanadas La Esquina",
            notes: "Almuerzo con Laura",
          },
        })
      );

      expect(edited.quickRecord.draft.amount).toBe("45.000");

      const saved = yield* run(RecordDraft.make({}));

      expect(saved.route).toEqual(Registrar.make({}));
      expect(saved.quickRecord).toMatchObject({
        draft: emptyDraft,
        progress: Confirmed.make({}),
        confirmations: 1,
      });
      expect(history(yield* until(showsRows(1)))).toMatchObject([
        {
          amount: "COP 45.000,00",
          direction: "outflow",
          dayKey: "12-20-2026",
          categoryId: categoryIds.restaurantes,
          counterparty: Option.some("Empanadas La Esquina"),
        },
      ]);
      expect(yield* savedNotes(server.api, yield* bearer)).toEqual(["Almuerzo con Laura"]);
      expect(yield* outbox).toEqual([]);

      const pressedAgain = yield* run(RecordDraft.make({}));

      expect(pressedAgain.quickRecord).toMatchObject({ confirmations: 1, pending: [] });
    })
  );

  it.effect("lets the server choose the Category and records an income today", () =>
    Effect.gen(function* () {
      const { run, until } = yield* recordingApp;

      yield* run(
        EditDraft.make({
          changes: { direction: "inflow", amount: "1.250.000,5", counterparty: "   " },
        })
      );

      const now = yield* DateTime.now;

      yield* run(RecordDraft.make({}));

      expect(history(yield* until(showsRows(1)))).toMatchObject([
        {
          amount: "COP 1.250.000,50",
          direction: "inflow",
          day: new Intl.DateTimeFormat("es-CO", {
            day: "numeric",
            month: "short",
            timeZone: "America/Bogota",
          }).format(DateTime.toEpochMillis(now)),
          categoryId: categoryIds.ingresos,
          counterparty: Option.none(),
        },
      ]);
    })
  );

  it.effect("offers the User's Categories on Registrar", () =>
    Effect.gen(function* () {
      const { run } = yield* recordingApp;
      const { quickRecord } = yield* run(Open.make({ route: Registrar.make({}) }));

      expect(quickRecord.categories.map(({ label }) => label)).toContain("Restaurantes");
    })
  );

  it.effect.each(["", "0,00"])("asks for an amount instead of sending %j", (amount) =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount, notes: "Taxi" } }));
      const before = proxy.requests(transactionsPath);
      const refused = yield* run(RecordDraft.make({}));

      expect(refused.quickRecord).toMatchObject({
        draft: { amount, notes: "Taxi" },
        progress: MissingAmount.make({}),
      });
      expect(proxy.requests(transactionsPath)).toBe(before);

      const edited = yield* run(EditDraft.make({ changes: { amount: "5" } }));

      expect(edited.quickRecord.progress).toEqual(Editing.make({}));
    })
  );

  it.effect("confirms before the server answers and records another meanwhile", () =>
    Effect.gen(function* () {
      const { proxy, run, until, outbox } = yield* recordingApp;
      const released = yield* Deferred.make<void>();

      const first = yield* proxy.askedNext(transactionsPath, heldUntil(Deferred.await(released)));

      yield* run(EditDraft.make({ changes: { amount: "8000", counterparty: "El Corral" } }));
      const confirmed = yield* run(RecordDraft.make({}));

      yield* first.asked;

      expect(confirmed.quickRecord).toMatchObject({
        draft: emptyDraft,
        progress: Confirmed.make({}),
        pending: [{ status: "Sending", draft: { amount: "8.000", counterparty: "El Corral" } }],
      });
      expect(yield* outbox).toHaveLength(1);

      yield* run(EditDraft.make({ changes: { amount: "9000" } }));
      expect((yield* run(RecordDraft.make({}))).quickRecord.confirmations).toBe(2);
      expect(history(yield* until((state) => history(state).length === 1))).toMatchObject([
        { amount: "COP 9.000,00" },
      ]);

      yield* Deferred.succeed(released, undefined);

      expect(history(yield* until(showsRows(2)))).toHaveLength(2);
      expect(yield* outbox).toEqual([]);
    })
  );

  it.effect("records once by itself when the answer is lost", () =>
    Effect.gen(function* () {
      const { proxy, run, until } = yield* recordingApp;

      proxy.answerNext(transactionsPath, lostAnswer);
      yield* run(EditDraft.make({ changes: { amount: "8000" } }));
      yield* run(RecordDraft.make({}));

      expect(history(yield* until(showsRows(1)))).toMatchObject([{ amount: "COP 8.000,00" }]);

      yield* run(EditDraft.make({ changes: { amount: "8000" } }));
      yield* run(RecordDraft.make({}));

      expect(history(yield* until(showsRows(2)))).toHaveLength(2);
    })
  );

  it.effect("keeps a failed recording, also after opening Fidy again, until it is retried", () =>
    Effect.gen(function* () {
      const { proxy, run, until, outbox, openApp } = yield* recordingApp;

      proxy.answerNext(transactionsPath, lostAnswer, unavailable, unavailable, unavailable);
      yield* run(EditDraft.make({ changes: { amount: "8000", counterparty: "El Corral" } }));
      yield* run(RecordDraft.make({}));
      yield* run(EditDraft.make({ changes: { amount: "9" } }));

      const failed = yield* until(hasFailed);

      expect(failed.quickRecord).toMatchObject({
        draft: { amount: "9" },
        pending: [{ status: "Failed", draft: { amount: "8.000", counterparty: "El Corral" } }],
      });

      const reopened = yield* openApp;
      const restored = yield* reopened.until(hasFailed);

      expect(restored.quickRecord.pending).toEqual(failed.quickRecord.pending);

      const retried = yield* reopened.run(RetryRecording.make({}));

      expect(retried.quickRecord.confirmations).toBe(1);
      expect(history(yield* reopened.until(showsRows(1)))).toMatchObject([
        { amount: "COP 8.000,00", counterparty: Option.some("El Corral") },
      ]);
      expect(yield* outbox).toEqual([]);
    })
  );

  it.effect("sends the same Transaction again after the User's time zone changed", () =>
    Effect.gen(function* () {
      const { server, proxy, run, until, bearer } = yield* recordingApp;

      proxy.answerNext(transactionsPath, lostAnswer, unavailable, unavailable, unavailable);
      yield* run(EditDraft.make({ changes: { amount: "8000", day: Option.some("2026-12-20") } }));
      yield* run(RecordDraft.make({}));
      yield* until(hasFailed);
      yield* chooseTimeZone(server.api, yield* bearer, "Asia/Tokyo");

      expect((yield* run(State.make({}))).session).toMatchObject({
        user: { timeZone: "Asia/Tokyo" },
      });

      yield* run(RetryRecording.make({}));

      const sent = yield* until(({ quickRecord }) => !quickRecord.pending.some(isSending));

      expect(sent.quickRecord.pending).toEqual([]);
      expect(history(yield* run(RefreshDashboard.make({})))).toHaveLength(1);
    })
  );

  it.effect("retries the latest failure first and leaves the other pending", () =>
    Effect.gen(function* () {
      const { proxy, run, until } = yield* recordingApp;

      const later = yield* DateTime.now.pipe(
        Effect.map(DateTime.add({ days: 2 })),
        Effect.map(DateTime.formatIsoDateUtc)
      );

      yield* Effect.forEach(["8000", "9000"], (amount) =>
        run(EditDraft.make({ changes: { amount, day: Option.some(later) } })).pipe(
          Effect.andThen(run(RecordDraft.make({})))
        )
      );
      yield* until(allFailed);

      const { asked } = yield* proxy.askedNext(transactionsPath, noAnswer);
      const retried = yield* run(RetryRecording.make({}));

      expect(
        retried.quickRecord.pending.map(({ draft, status }) => [draft.amount, status])
      ).toEqual([
        ["8.000", "Failed"],
        ["9.000", "Sending"],
      ]);

      yield* asked;
      expect(proxy.retryKeys.size).toBe(3);

      const [, resent] = retried.quickRecord.pending;
      const { retryKey } = Option.getOrThrow(Option.fromUndefinedOr(resent));
      const hiddenWhileSending = yield* run(HideFailure.make({ retryKey }));

      expect(hiddenWhileSending.quickRecord.hiddenFailures).toEqual([]);
    })
  );

  it.effect("hides one failure at a time, keeps it pending and shows it after leaving Fidy", () =>
    Effect.gen(function* () {
      const { run, until, outbox, openApp } = yield* recordingApp;

      const shownAmount = ({ quickRecord }: Observed): Option.Option<string> =>
        Option.map(latestFailed(quickRecord), ({ draft }) => draft.amount);

      const hideShown = Effect.gen(function* () {
        const { quickRecord } = yield* run(State.make({}));
        const { retryKey } = Option.getOrThrow(latestFailed(quickRecord));

        return yield* run(HideFailure.make({ retryKey }));
      });

      const later = yield* DateTime.now.pipe(
        Effect.map(DateTime.add({ days: 2 })),
        Effect.map(DateTime.formatIsoDateUtc)
      );

      const fail = (amount: string): Effect.Effect<Observed, SessionFailure> =>
        run(EditDraft.make({ changes: { amount, day: Option.some(later) } })).pipe(
          Effect.andThen(run(RecordDraft.make({}))),
          Effect.andThen(
            until((state) => allFailed(state) && Option.contains(shownAmount(state), amount))
          )
        );

      yield* fail("800");
      yield* fail("900");

      const stored = yield* outbox;

      expect(shownAmount(yield* hideShown)).toEqual(Option.some("800"));
      expect(shownAmount(yield* hideShown)).toEqual(Option.none());

      yield* run(RetryRecording.make({}));
      expect(yield* outbox).toEqual(stored);

      expect(shownAmount(yield* fail("700"))).toEqual(Option.some("700"));
      yield* hideShown;

      yield* run(ChangePresence.make({ presence: "inactive" }));
      expect(shownAmount(yield* run(ChangePresence.make({ presence: "active" })))).toEqual(
        Option.none()
      );

      expect(shownAmount(yield* run(ChangePresence.make({ presence: "background" })))).toEqual(
        Option.none()
      );
      expect(shownAmount(yield* run(ChangePresence.make({ presence: "active" })))).toEqual(
        Option.some("700")
      );

      yield* hideShown;

      const reopened = yield* openApp;

      expect(shownAmount(yield* reopened.until(hasFailed))).toEqual(Option.some("700"));
    })
  );

  it.effect("sends on opening what was being sent when Fidy closed", () =>
    Effect.gen(function* () {
      const { proxy, run, openApp } = yield* recordingApp;
      const sending = yield* proxy.askedNext(transactionsPath, noAnswer);

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Almuerzo" } }));
      yield* run(RecordDraft.make({}));
      yield* sending.asked;

      const reopened = yield* openApp;

      expect(history(yield* reopened.until(showsRows(1)))).toMatchObject([
        { amount: "COP 8.000,00" },
      ]);
    })
  );

  it.effect("never records in the WebSession of the User who logs in next", () =>
    Effect.gen(function* () {
      const { proxy, run, outbox, waitsToRetry } = yield* recordingApp;
      const released = yield* Deferred.make<void>();

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Privado" } }));

      const recording = yield* proxy.askedNext(transactionsPath, limitedOnceReleased(released));

      yield* run(RecordDraft.make({}));
      yield* recording.asked;
      expect(yield* outbox).toHaveLength(1);

      yield* run(Logout.make({}));
      expect(yield* outbox).toEqual([]);

      yield* run(Login.make({ as: "bob" }));
      yield* Deferred.succeed(released, undefined);
      yield* waitsToRetry;
      const sent = proxy.requests(transactionsPath);

      const bob = yield* run(RefreshDashboard.make({}));

      expect(history(bob)).toEqual([]);
      expect(proxy.requests(transactionsPath)).toBe(sent + 1);
      expect(bob.quickRecord).toMatchObject({ draft: emptyDraft, pending: [] });
      expect(yield* outbox).toEqual([]);
    })
  );

  it.effect("closes the open detail on recording or opening another tab", () =>
    Effect.gen(function* () {
      const { run } = yield* recordingApp;
      const notes = OpenDetail.make({ detail: Option.some("notes") });

      const opened = yield* run(notes);

      expect(opened.quickRecord.opened).toEqual(Option.some("notes"));

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Con Laura" } }));
      const saved = yield* run(RecordDraft.make({}));

      expect(saved.quickRecord).toMatchObject({ opened: Option.none(), draft: emptyDraft });

      const next = yield* run(EditDraft.make({ changes: { amount: "9000" } }));

      expect(next.quickRecord.progress).toEqual(Editing.make({}));

      yield* run(notes);
      const left = yield* run(Open.make({ route: Inicio.make({}) }));

      expect(left.quickRecord.opened).toEqual(Option.none());
    })
  );

  it.effect("ends the WebSession and its draft when the server no longer accepts it", () =>
    Effect.gen(function* () {
      const { server, run, until, bearer } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Privado" } }));
      yield* endOnServer(server, yield* bearer);

      yield* run(RecordDraft.make({}));
      const ended = yield* until(({ session }) => Predicate.isTagged(session, "SignedOut"));

      expect(ended.session).toEqual(signedOut);
      expect(ended.quickRecord).toMatchObject({ draft: emptyDraft, pending: [] });

      const late = yield* run(EditDraft.make({ changes: { notes: "Privado" } }));

      expect(late.quickRecord.draft).toEqual(emptyDraft);
    })
  );
});
