import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { type CategoryId, categoryIds } from "@fidy/server/client";
import { Deferred, Effect, Fiber, Layer, Match, Option, Predicate, Ref } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { type AppServices, Login, Logout, State, runCommand } from "@/commands/catalog";
import { LoginApproval, postToFixture } from "@/commands/login-approval.fixture";
import { RecoveryClipboard } from "@/features/authentication/contract";
import { OpenedPage } from "@/commands/opened-page.fixture";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import { AppleSignIns } from "@/commands/apple-sign-in.fixture";
import { appCore } from "@/composition";
import {
  DashboardSignedOut,
  type DashboardState,
  type FeedState,
  FocusBar,
  type FocusedBars,
  MoreTransactions,
  RefreshDashboard,
  SelectPeriod,
} from "@/features/dashboard/contract";
import { dashboardAtom, feedPageSize } from "@/features/dashboard/model";
import { Navigator } from "@/navigation/navigator";
import { type SessionFailure, signedOut } from "@/session/contract";
import { ApiOrigin, WebSessionOwner } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { type HeadlessApp, nativeHttpClient, newPhone } from "@/runtime";
import { type LocalServer, LocalServerProcess, localServer } from "./local-server";

type Hold = Readonly<{
  path: string;
  entered: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
}>;

type Faults = Readonly<{
  hold: Ref.Ref<Option.Option<Hold>>;
  rejected: Ref.Ref<boolean>;
  unavailable: Ref.Ref<boolean>;
  historyUnavailable: Ref.Ref<boolean>;
}>;

const unavailableStatus = 503;

const pathOf = (url: string): string => new URL(url).pathname;

const revokedBearer = "A".repeat(43);

const holdsPath =
  (path: string) =>
  (pending: Hold): boolean =>
    pending.path === path;

const takeHold = (
  hold: Ref.Ref<Option.Option<Hold>>,
  path: string
): Effect.Effect<Option.Option<Hold>> =>
  Ref.modify(hold, (current) =>
    Option.exists(current, holdsPath(path))
      ? [current, Option.none<Hold>()]
      : [Option.none<Hold>(), current]
  );

const faultyClient = ({
  hold,
  rejected,
  unavailable,
  historyUnavailable,
}: Faults): Layer.Layer<HttpClient.HttpClient> =>
  HttpClient.HttpClient.pipe(
    Effect.map((base) => {
      const outages = new Map([
        ["/transactions/totals", unavailable],
        ["/transactions", historyUnavailable],
      ]);

      return HttpClient.transform(base, (response, request) =>
        Effect.gen(function* () {
          const path = pathOf(request.url);

          if (yield* Ref.get(rejected)) {
            if (path === "/transactions/totals") {
              return yield* base.execute(HttpClientRequest.bearerToken(request, revokedBearer));
            }

            if (path === "/user") {
              return HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: unavailableStatus })
              );
            }
          }

          const outage = outages.get(path);

          if (outage !== undefined && (yield* Ref.get(outage))) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(null, { status: unavailableStatus })
            );
          }

          const held = yield* takeHold(hold, path);

          if (Option.isSome(held)) {
            yield* Deferred.succeed(held.value.entered, undefined);
            yield* Deferred.await(held.value.release);
          }

          return yield* response;
        })
      );
    }),
    Layer.effect(HttpClient.HttpClient),
    Layer.provide(nativeHttpClient)
  );

const appWith = (server: LocalServer, faults: Faults): Layer.Layer<HeadlessApp> =>
  appCore.pipe(
    Layer.provideMerge(Navigator.memory),
    Layer.provideMerge(LoginApproval.layer(server.fixtures)),
    Layer.provideMerge(ProviderSheets.fixture),
    Layer.provideMerge(AppleSignIns.layer(server.fixtures)),
    Layer.provideMerge(OpenedPage.fixture),
    Layer.provideMerge(RecoveryClipboard.memory),
    Layer.provideMerge(newPhone),
    Layer.provideMerge(faultyClient(faults)),
    Layer.provide(Layer.succeed(ApiOrigin, server.api))
  );

const seedLedger = (
  server: LocalServer,
  ledger: string
): Effect.Effect<boolean, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    return yield* postToFixture({
      client: yield* HttpClient.HttpClient,
      url: new URL("/seed", server.fixtures),
      body: { as: "alice", ledger },
    }).pipe(Effect.as(true));
  }).pipe(Effect.orDie);

const historyLength = 70;

const history = Array.from({ length: historyLength }, (_, index) => `Comercio ${index + 1}`);

type LoadedHistory = Readonly<{ counterparties: ReadonlyArray<string>; more: boolean }>;

const loaded = (feed: FeedState): LoadedHistory =>
  Match.value(feed).pipe(
    Match.tag("Ready", (ready) => ({
      counterparties: ready.rows.flatMap((row) => Option.toArray(row.counterparty)),
      more: Option.isSome(ready.cursor),
    })),
    Match.orElse(({ _tag }) => {
      throw new Error(`Expected loaded history, got ${_tag}`);
    })
  );

const faultyApp = Effect.gen(function* () {
  const server = yield* localServer;

  const faults: Faults = {
    hold: yield* Ref.make(Option.none<Hold>()),
    rejected: yield* Ref.make(false),
    unavailable: yield* Ref.make(false),
    historyUnavailable: yield* Ref.make(false),
  };

  return {
    faults,
    server,
    users: server.users,
    services: yield* Layer.build(appWith(server, faults)),
  };
});

const withDollarsAndHiddenBar = (state: DashboardState, hidden: CategoryId): DashboardState => {
  if (!Predicate.isTagged(state, "Ready")) throw new Error(`Expected a summary, got ${state._tag}`);

  const cards = state.summary.currencies.map((card) => ({
    ...card,
    bars: [
      ...card.bars,
      ...card.bars
        .slice(0, 1)
        .map((bar) => ({ ...bar, category: { ...bar.category, id: hidden } })),
    ],
  }));

  const dollars = cards.map((card) => ({ ...card, currency: "USD" as const }));

  return { ...state, summary: { ...state.summary, currencies: [...cards, ...dollars] } };
};

const switchToBob = Effect.gen(function* () {
  const owner = yield* WebSessionOwner;
  const approval = yield* LoginApproval;

  yield* owner.logout;
  yield* owner.login(({ publicCode }) => approval.approve(publicCode, "bob"), "final");
});

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("the Dashboard across WebSession changes", (it) => {
  it.effect(
    "writes a Dashboard read that outlives its WebSession only to the retired session",
    () =>
      Effect.gen(function* () {
        const { faults, services, users } = yield* faultyApp;

        yield* Effect.gen(function* () {
          yield* runCommand(Login.make({ as: "alice" }));

          const hold: Hold = {
            path: "/transactions/totals",
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };

          yield* Ref.set(faults.hold, Option.some(hold));

          const late = yield* Effect.forkChild(
            runCommand(SelectPeriod.make({ period: "last-month" }))
          );

          yield* Deferred.await(hold.entered);
          yield* switchToBob;
          yield* Deferred.succeed(hold.release, undefined);
          yield* Fiber.join(late);

          const state = yield* runCommand(State.make({}));

          expect(state.session).toMatchObject({ user: { id: users.bob } });
          expect(state.dashboard).toMatchObject({
            period: "this-month",
            summary: {},
          });
        }).pipe(Effect.provideContext(services));
      })
  );

  it.effect("leaves the next User signed in when a User read outlives its WebSession", () =>
    Effect.gen(function* () {
      const { faults, services, users } = yield* faultyApp;

      yield* Effect.gen(function* () {
        yield* runCommand(Login.make({ as: "alice" }));

        const hold: Hold = {
          path: "/user",
          entered: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };

        yield* Ref.set(faults.hold, Option.some(hold));

        const late = yield* Effect.forkChild(runCommand(State.make({})));

        yield* Deferred.await(hold.entered);
        yield* runCommand(Logout.make({}));
        yield* runCommand(Login.make({ as: "bob" }));
        yield* Deferred.succeed(hold.release, undefined);
        yield* Fiber.join(late);

        expect(Option.isSome(yield* (yield* SecureStorage).read)).toBe(true);
        expect((yield* runCommand(State.make({}))).session).toMatchObject({
          user: { id: users.bob },
        });
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("signs out on a Dashboard 401 even when the User read is unavailable", () =>
    Effect.gen(function* () {
      const { faults, services } = yield* faultyApp;

      yield* Effect.gen(function* () {
        yield* runCommand(Login.make({ as: "alice" }));
        yield* Ref.set(faults.rejected, true);

        expect(yield* runCommand(SelectPeriod.make({ period: "last-month" }))).toMatchObject({
          session: signedOut,
          dashboard: DashboardSignedOut.make({}),
        });
        expect(Option.isNone(yield* (yield* SecureStorage).read)).toBe(true);
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("keeps the WebSession and the loaded summary when a Dashboard read fails", () =>
    Effect.gen(function* () {
      const { faults, services, users } = yield* faultyApp;

      yield* Effect.gen(function* () {
        const loadedState = yield* runCommand(Login.make({ as: "alice" }));
        yield* Ref.set(faults.unavailable, true);

        const state = yield* runCommand(SelectPeriod.make({ period: "last-month" }));

        expect(state.session).toMatchObject({ user: { id: users.alice } });
        expect(state.dashboard).toEqual({ ...loadedState.dashboard, refreshFailed: true });
        expect(state.dashboard).toMatchObject({
          period: "this-month",
          summary: { requested: "this-month" },
        });
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("refreshing recovers each part of Inicio whose read failed", () =>
    Effect.gen(function* () {
      const { faults, services } = yield* faultyApp;

      yield* Effect.gen(function* () {
        const fresh = yield* runCommand(Login.make({ as: "alice" }));

        yield* Ref.set(faults.unavailable, true);
        yield* Ref.set(faults.historyUnavailable, true);

        const failed = yield* runCommand(RefreshDashboard.make({}));

        expect(failed.dashboard).toEqual({ ...fresh.dashboard, refreshFailed: true });
        expect(failed.feed).toEqual({ ...fresh.feed, refreshFailed: true });

        yield* Ref.set(faults.unavailable, false);

        const summaryRead = yield* runCommand(RefreshDashboard.make({}));

        expect(summaryRead.dashboard).toEqual(fresh.dashboard);
        expect(summaryRead.feed).toEqual(failed.feed);

        yield* Ref.set(faults.historyUnavailable, false);

        expect((yield* runCommand(RefreshDashboard.make({}))).feed).toEqual(fresh.feed);
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("focuses only a bar that Inicio draws, one at a time, until the card has no bars", () =>
    Effect.gen(function* () {
      const { server, services } = yield* faultyApp;
      const { restaurantes, mercado, salud } = categoryIds;

      const focus = (
        currency: "COP" | "USD",
        category: CategoryId
      ): Effect.Effect<FocusedBars, SessionFailure, AppServices> =>
        Effect.map(
          runCommand(FocusBar.make({ bar: { currency, category } })),
          ({ focusedBars }) => focusedBars
        );

      expect(yield* seedLedger(server, "full")).toBe(true);

      yield* Effect.gen(function* () {
        expect(yield* focus("COP", restaurantes)).toEqual({});

        yield* runCommand(Login.make({ as: "alice" }));

        expect(yield* focus("COP", restaurantes)).toEqual({ COP: restaurantes });
        expect(yield* focus("COP", salud)).toEqual({ COP: restaurantes });
        expect(yield* focus("USD", restaurantes)).toEqual({ COP: restaurantes });
        expect(yield* focus("COP", mercado)).toEqual({ COP: mercado });
        expect((yield* runCommand(RefreshDashboard.make({}))).focusedBars).toEqual({
          COP: mercado,
        });
        expect(yield* focus("COP", mercado)).toEqual({});

        yield* focus("COP", mercado);
        yield* runCommand(SelectPeriod.make({ period: "last-month" }));

        expect(
          (yield* runCommand(SelectPeriod.make({ period: "this-month" }))).focusedBars
        ).toEqual({});
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("each Currency keeps its own focused bar, never one behind the bar limit", () =>
    Effect.gen(function* () {
      const { server, services } = yield* faultyApp;
      const { restaurantes, mercado, salud } = categoryIds;

      expect(yield* seedLedger(server, "full")).toBe(true);

      yield* Effect.gen(function* () {
        const { dashboard } = yield* runCommand(Login.make({ as: "alice" }));
        const registry = yield* (yield* WebSessionOwner).registry;

        registry.set(dashboardAtom, withDollarsAndHiddenBar(dashboard, salud));

        yield* runCommand(FocusBar.make({ bar: { currency: "COP", category: mercado } }));
        yield* runCommand(FocusBar.make({ bar: { currency: "USD", category: restaurantes } }));

        const state = yield* runCommand(
          FocusBar.make({ bar: { currency: "USD", category: salud } })
        );

        expect(state.focusedBars).toEqual({ COP: mercado, USD: restaurantes });
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("keeps the loaded history and retries an older page that failed", () =>
    Effect.gen(function* () {
      const { faults, server, services } = yield* faultyApp;

      expect(yield* seedLedger(server, "history")).toBe(true);

      yield* Effect.gen(function* () {
        const first = loaded((yield* runCommand(Login.make({ as: "alice" }))).feed);

        yield* Ref.set(faults.historyUnavailable, true);

        expect(loaded((yield* runCommand(MoreTransactions.make({}))).feed)).toEqual(first);

        yield* Ref.set(faults.historyUnavailable, false);

        expect(loaded((yield* runCommand(MoreTransactions.make({}))).feed).counterparties).toEqual(
          history
        );
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("pages older transactions until the history ends", () =>
    Effect.gen(function* () {
      const { server, services } = yield* faultyApp;

      expect(yield* seedLedger(server, "history")).toBe(true);

      yield* Effect.gen(function* () {
        const first = loaded((yield* runCommand(Login.make({ as: "alice" }))).feed);

        expect(first.counterparties).toHaveLength(feedPageSize);
        expect(first.counterparties[0]).toBe("Comercio 1");
        expect(first.more).toBe(true);

        const all = loaded((yield* runCommand(MoreTransactions.make({}))).feed);

        expect(all.counterparties).toEqual(history);
        expect(all.more).toBe(false);
        expect(loaded((yield* runCommand(MoreTransactions.make({}))).feed)).toEqual(all);
      }).pipe(Effect.provideContext(services));
    })
  );

  it.effect("drops an older page that outlives its WebSession", () =>
    Effect.gen(function* () {
      const { faults, server, services, users } = yield* faultyApp;

      expect(yield* seedLedger(server, "history")).toBe(true);

      yield* Effect.gen(function* () {
        yield* runCommand(Login.make({ as: "alice" }));

        const hold: Hold = {
          path: "/transactions",
          entered: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };

        yield* Ref.set(faults.hold, Option.some(hold));

        const late = yield* Effect.forkChild(runCommand(MoreTransactions.make({})));

        yield* Deferred.await(hold.entered);
        yield* switchToBob;
        yield* Deferred.succeed(hold.release, undefined);
        yield* Fiber.join(late);

        const state = yield* runCommand(State.make({}));

        expect(state.session).toMatchObject({ user: { id: users.bob } });
        expect(loaded(state.feed)).toEqual({ counterparties: [], more: false });
      }).pipe(Effect.provideContext(services));
    })
  );
});
