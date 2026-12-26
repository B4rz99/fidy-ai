import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import { DateTime, Deferred, Effect, Fiber, Layer, Option, Predicate } from "effect";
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
import type { FeedRow } from "@/features/dashboard/contract";
import {
  EditDraft,
  Editing,
  MissingAmount,
  RecordDraft,
  Recording,
  Refused,
  Uncertain,
  emptyDraft,
} from "@/features/quick-record/contract";
import { Registrar } from "@/navigation/routes";
import { nativeHttpClient } from "@/runtime";
import type { SessionFailure } from "@/session/contract";
import { localApp } from "./local-app";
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

  return { proxy, run };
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
      const { run } = yield* recordingApp;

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
        progress: { amount: "−COP 45.000" },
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

      const saved = yield* run(RecordDraft.make({}));

      const now = yield* DateTime.now;

      expect(saved.quickRecord.progress).toMatchObject({ amount: "+COP 1.250.000,5" });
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

  it.effect.each(["", "0", "0,00"])("asks for an amount instead of sending %j", (amount) =>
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
          changes: { amount: "8000", day: Option.some(later), counterparty: "Taxi" },
        })
      );

      const refused = yield* run(RecordDraft.make({}));

      expect(refused.quickRecord).toMatchObject({
        draft: { amount: "8.000", day: Option.some(later), counterparty: "Taxi" },
        progress: Refused.make({}),
      });
      expect(history(refused)).toEqual([]);
    })
  );

  it.effect("warns that a lost answer may already be recorded and records again on request", () =>
    Effect.gen(function* () {
      const { proxy, run } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000", counterparty: "Taxi" } }));
      proxy.answerNext(transactionsPath, lostAnswer);

      const uncertain = yield* run(RecordDraft.make({}));

      expect(uncertain.quickRecord).toMatchObject({
        draft: { amount: "8.000", counterparty: "Taxi" },
        progress: Uncertain.make({}),
      });

      const again = yield* run(RecordDraft.make({}));

      expect(again.quickRecord).toMatchObject({
        draft: emptyDraft,
        progress: { amount: "−COP 8.000" },
      });
      expect(history(again)).toHaveLength(2);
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

      expect((yield* run(State.make({}))).quickRecord).toMatchObject({
        draft: { amount: "8.000" },
        progress: Uncertain.make({}),
      });
    })
  );

  it.effect("clears the draft when the WebSession ends", () =>
    Effect.gen(function* () {
      const { run } = yield* recordingApp;

      yield* run(EditDraft.make({ changes: { amount: "8000", notes: "Privado" } }));

      expect((yield* run(Logout.make({}))).quickRecord.draft).toEqual(emptyDraft);
    })
  );
});
