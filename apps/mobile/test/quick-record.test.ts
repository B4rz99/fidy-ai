import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import {
  DateTime,
  Deferred,
  Effect,
  Layer,
  Option,
  Predicate,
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
import { type FeedRow, RefreshDashboard } from "@/features/dashboard/contract";
import {
  EditDraft,
  Editing,
  MissingAmount,
  OpenDetail,
  RecordDraft,
  Recorded,
  RetryRecording,
  emptyDraft,
} from "@/features/quick-record/contract";
import { SecureStorage } from "@/session/secure-storage";
import { Inicio, Registrar } from "@/navigation/routes";
import { nativeHttpClient } from "@/runtime";
import { type SessionFailure, signedOut } from "@/session/contract";
import { endOnServer, localApp, storedBearer } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import { heldUntil, lostAnswer, noAnswer, pairingProxy, unavailable } from "./pairing-proxy";

const transactionsPath = "/transactions";

const appOn = Effect.fn(function* (
  server: Parameters<typeof localApp>[0],
  kept: Layer.Layer<SecureStorage>
) {
  const inApp = yield* localApp(server, kept);

  const run = (command: AppCommand): Effect.Effect<AppState, SessionFailure> =>
    inApp<AppState, SessionFailure>(
      runCommand(command) satisfies Effect.Effect<AppState, SessionFailure, AppServices>
    );

  const until = (reached: (state: AppState) => boolean): Effect.Effect<AppState, SessionFailure> =>
    run(State.make({})).pipe(
      Effect.repeat({ until: reached, schedule: Schedule.spaced("20 millis") }),
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.die("The app did not reach the expected state"),
      })
    );

  const bearer = inApp(storedBearer).pipe(
    Effect.map((stored) => stored.pipe(Option.getOrThrow, Redacted.value))
  );

  return { run, until, bearer };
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

const allFailed = ({ quickRecord }: AppState): boolean =>
  quickRecord.pending.every(({ status }) => status === "Failed");

const hasFailed = ({ quickRecord }: AppState): boolean =>
  quickRecord.pending.some(({ status }) => status === "Failed");

const limitedOnceReleased = (released: Deferred.Deferred<void>) => (): Effect.Effect<Response> =>
  Effect.as(
    Deferred.await(released),
    Response.json(
      { error: { code: "rate_limited", message: "Espera", retryAfterSeconds: 1 }, next: [] },
      { status: 429 }
    )
  );

const savedNotes = Effect.fn(function* (api: string, bearer: string) {
  const client = yield* HttpClient.HttpClient;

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

const history = ({ feed }: AppState): ReadonlyArray<FeedRow> =>
  Predicate.isTagged(feed, "Ready") ? feed.rows : [];

const showsRows =
  (count: number) =>
  (state: AppState): boolean =>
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
        progress: Recorded.make({}),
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
        progress: Recorded.make({}),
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

  it.effect("retries the latest failure first and leaves the other pending", () =>
    Effect.gen(function* () {
      const { run, until } = yield* recordingApp;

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

      const retried = yield* run(RetryRecording.make({}));

      expect(
        retried.quickRecord.pending.map(({ draft, status }) => [draft.amount, status])
      ).toEqual([
        ["8.000", "Failed"],
        ["9.000", "Sending"],
      ]);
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
      const { proxy, run, outbox } = yield* recordingApp;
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
      yield* Effect.sleep("2 seconds");

      const bob = yield* run(RefreshDashboard.make({}));

      expect(history(bob)).toEqual([]);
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
