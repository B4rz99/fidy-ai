import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import {
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Redacted,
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
  Recording,
  Refused,
  emptyDraft,
} from "@/features/quick-record/contract";
import { Inicio, Registrar } from "@/navigation/routes";
import { nativeHttpClient } from "@/runtime";
import { type SessionFailure, signedOut } from "@/session/contract";
import { endOnServer, localApp, storedBearer } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import { heldUntil, lostAnswer, noAnswer, pairingProxy } from "./pairing-proxy";

const transactionsPath = "/transactions";

const recordingApp = Effect.gen(function* () {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);
  const inApp = yield* localApp({ api: proxy.api, fixtures: server.fixtures });

  const run = (command: AppCommand): Effect.Effect<AppState, SessionFailure> =>
    inApp<AppState, SessionFailure>(
      runCommand(command) satisfies Effect.Effect<AppState, SessionFailure, AppServices>
    );

  yield* run(Login.make({ as: "alice" }));
  yield* run(Open.make({ route: Registrar.make({}) }));

  const bearer = inApp(storedBearer).pipe(
    Effect.map((stored) => stored.pipe(Option.getOrThrow, Redacted.value))
  );

  return { server, proxy, run, bearer };
});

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

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("recording a Transaction by hand", (it) => {
  it.effect("records every detail, stays on Registrar and clears the draft", () =>
    Effect.gen(function* () {
      const { server, run, bearer } = yield* recordingApp;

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
        recorded: Option.some(expect.any(String)),
      });
      expect(history(saved)).toMatchObject([
        {
          amount: "COP 45.000,00",
          direction: "outflow",
          dayKey: "12-20-2026",
          categoryId: categoryIds.restaurantes,
          counterparty: Option.some("Empanadas La Esquina"),
        },
      ]);
      expect(yield* savedNotes(server.api, yield* bearer)).toEqual(["Almuerzo con Laura"]);

      const pressedAgain = yield* run(RecordDraft.make({}));

      expect(pressedAgain.quickRecord.progress).toEqual(saved.quickRecord.progress);
    })
  );

  it.effect("lets the server choose the Category and records an income today", () =>
    Effect.gen(function* () {
      const { run } = yield* recordingApp;

      yield* run(
        EditDraft.make({
          changes: { direction: "inflow", amount: "1.250.000,5", counterparty: "   " },
        })
      );

      const now = yield* DateTime.now;
      const saved = yield* run(RecordDraft.make({}));

      expect(history(saved)).toMatchObject([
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

  it.effect("keeps the draft when the server refuses a future day", () =>
    Effect.gen(function* () {
      const { run } = yield* recordingApp;

      const later = yield* DateTime.now.pipe(
        Effect.map(DateTime.add({ days: 2 })),
        Effect.map(DateTime.formatIsoDateUtc)
      );

      yield* run(
        EditDraft.make({
          changes: { amount: "8000", day: Option.some(later), counterparty: "El Corral" },
        })
      );

      const refused = yield* run(RecordDraft.make({}));

      expect(refused.quickRecord).toMatchObject({
        draft: { amount: "8.000", day: Option.some(later), counterparty: "El Corral" },
        progress: Refused.make({}),
      });
      expect(history(refused)).toEqual([]);
    })
  );

  it.effect("warns about a lost answer and does not duplicate it when recording again", () =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000", counterparty: "El Corral" } }));
      proxy.answerNext(transactionsPath, lostAnswer);

      const uncertain = yield* run(RecordDraft.make({}));

      expect(uncertain.quickRecord).toMatchObject({
        draft: { amount: "8.000", counterparty: "El Corral" },
      });
      expect(Predicate.isTagged(uncertain.quickRecord.progress, "Uncertain")).toBe(true);
      expect(history(uncertain)).toHaveLength(1);

      const again = yield* run(RecordDraft.make({}));

      expect(again.quickRecord).toMatchObject({
        draft: emptyDraft,
        progress: Recorded.make({}),
      });
      expect(history(again)).toHaveLength(1);

      yield* run(EditDraft.make({ changes: { amount: "8000", counterparty: "El Corral" } }));

      expect(history(yield* run(RecordDraft.make({})))).toHaveLength(2);
    })
  );

  it.effect("records once and ignores edits while the server has not answered", () =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;
      const released = yield* Deferred.make<void>();

      yield* run(EditDraft.make({ changes: { amount: "8000" } }));

      const recording = yield* proxy.askedNext(
        transactionsPath,
        heldUntil(Deferred.await(released))
      );

      const first = yield* Effect.forkChild(run(RecordDraft.make({})));
      yield* recording.asked;

      yield* run(RecordDraft.make({}));
      const edited = yield* run(EditDraft.make({ changes: { amount: "9" } }));

      expect(edited.quickRecord).toMatchObject({
        draft: { amount: "8.000" },
        progress: Recording.make({}),
      });

      yield* Deferred.succeed(released, undefined);

      expect(history(yield* Fiber.join(first))).toMatchObject([{ amount: "COP 8.000,00" }]);
    })
  );

  it.effect("does not know whether an interrupted recording was saved", () =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000" } }));

      const recording = yield* proxy.askedNext(transactionsPath, noAnswer);
      const left = yield* Effect.forkChild(run(RecordDraft.make({})));

      yield* recording.asked;
      yield* Fiber.interrupt(left);

      const after = yield* run(State.make({}));

      expect(after.quickRecord).toMatchObject({
        draft: { amount: "8.000" },
      });
      expect(Predicate.isTagged(after.quickRecord.progress, "Uncertain")).toBe(true);
    })
  );

  it.effect("never records in the WebSession of the User who logs in next", () =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;
      const released = yield* Deferred.make<void>();

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Privado" } }));

      const recording = yield* proxy.askedNext(transactionsPath, limitedOnceReleased(released));
      const left = yield* Effect.forkChild(run(RecordDraft.make({})));

      yield* recording.asked;
      yield* run(Logout.make({}));
      yield* run(Login.make({ as: "bob" }));
      yield* Deferred.succeed(released, undefined);
      yield* Fiber.join(left);

      const bob = yield* run(RefreshDashboard.make({}));

      expect(history(bob)).toEqual([]);
      expect(bob.quickRecord).toMatchObject({ draft: emptyDraft, progress: Editing.make({}) });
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
      const { server, run, bearer } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Privado" } }));
      yield* endOnServer(server, yield* bearer);

      const ended = yield* run(RecordDraft.make({}));

      expect(ended.session).toEqual(signedOut);
      expect(ended.quickRecord.draft).toEqual(emptyDraft);

      const late = yield* run(EditDraft.make({ changes: { notes: "Privado" } }));

      expect(late.quickRecord.draft).toEqual(emptyDraft);
    })
  );
});
