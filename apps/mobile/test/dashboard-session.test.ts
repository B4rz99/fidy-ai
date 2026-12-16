import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { type Context, Deferred, Effect, Fiber, Layer, Match, Option, Ref } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Login, Logout, State, runCommand } from "@/commands/catalog";
import { LoginApproval, postToFixture } from "@/commands/login-approval.fixture";
import { ExternalPage, RecoveryClipboard } from "@/features/authentication/contract";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import { appCore } from "@/composition";
import {
  DashboardSignedOut,
  type FeedState,
  MoreTransactions,
  SelectPeriod,
} from "@/features/dashboard/contract";
import { feedPageSize } from "@/features/dashboard/model";
import { Navigator } from "@/navigation/navigator";
import { signedOut } from "@/session/contract";
import { ApiOrigin, WebSessionOwner } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { type HeadlessApp, nativeHttpClient } from "@/runtime";
import { type LocalServer, localServer, perTestFixture, useLocalServer } from "./local-server";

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
    Layer.provideMerge(ExternalPage.memory),
    Layer.provideMerge(RecoveryClipboard.memory),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(faultyClient(faults)),
    Layer.provide(Layer.succeed(ApiOrigin, server.api))
  );

const seedHistory = (server: LocalServer): Effect.Effect<boolean, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    return yield* postToFixture({
      client: yield* HttpClient.HttpClient,
      url: new URL("/seed", server.fixtures),
      body: { as: "alice", ledger: "history" },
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

const loginAs = (
  owner: WebSessionOwner["Service"],
  approval: LoginApproval["Service"],
  as: "alice" | "bob"
): ReturnType<WebSessionOwner["Service"]["login"]> =>
  owner.login(({ publicCode }) => approval.approve(publicCode, as));

type FaultyApp = Readonly<{
  faults: Faults;
  server: LocalServer;
  users: LocalServer["users"];
  services: Context.Context<HeadlessApp>;
}>;

const useFaultyApp = (withHistory: boolean = false): Effect.Effect<FaultyApp> =>
  perTestFixture(
    Effect.gen(function* () {
      const server = yield* localServer;

      const faults: Faults = {
        hold: yield* Ref.make(Option.none<Hold>()),
        rejected: yield* Ref.make(false),
        unavailable: yield* Ref.make(false),
        historyUnavailable: yield* Ref.make(false),
      };

      const services = yield* Layer.build(appWith(server, faults));

      if (withHistory) {
        yield* seedHistory(server).pipe(Effect.provideContext(services));
      }

      return {
        faults,
        server,
        users: server.users,
        services,
      };
    })
  );

const dashboardLayer = Layer.merge(BunServices.layer, nativeHttpClient);

it.layer(dashboardLayer, { excludeTestServices: true })(
  "the Dashboard across WebSession changes with an empty ledger",
  (it) => {
    useLocalServer();
    const faultyApp = useFaultyApp();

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

            const owner = yield* WebSessionOwner;
            const approval = yield* LoginApproval;

            yield* owner.logout;
            yield* loginAs(owner, approval, "bob");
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
  }
);

it.layer(dashboardLayer, { excludeTestServices: true })(
  "the Dashboard across WebSession changes with seeded history",
  (it) => {
    useLocalServer();
    const faultyApp = useFaultyApp(true);

    it.effect("keeps the loaded history and retries an older page that failed", () =>
      Effect.gen(function* () {
        const { faults, services } = yield* faultyApp;

        yield* Effect.gen(function* () {
          const first = loaded((yield* runCommand(Login.make({ as: "alice" }))).feed);

          yield* Ref.set(faults.historyUnavailable, true);

          expect(loaded((yield* runCommand(MoreTransactions.make({}))).feed)).toEqual(first);

          yield* Ref.set(faults.historyUnavailable, false);

          expect(
            loaded((yield* runCommand(MoreTransactions.make({}))).feed).counterparties
          ).toEqual(history);
        }).pipe(Effect.provideContext(services));
      })
    );

    it.effect("pages older transactions until the history ends", () =>
      Effect.gen(function* () {
        const { services } = yield* faultyApp;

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
        const { faults, services, users } = yield* faultyApp;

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

          const owner = yield* WebSessionOwner;
          const approval = yield* LoginApproval;

          yield* owner.logout;
          yield* loginAs(owner, approval, "bob");
          yield* Deferred.succeed(hold.release, undefined);
          yield* Fiber.join(late);

          const state = yield* runCommand(State.make({}));

          expect(state.session).toMatchObject({ user: { id: users.bob } });
          expect(loaded(state.feed)).toEqual({ counterparties: [], more: false });
        }).pipe(Effect.provideContext(services));
      })
    );
  }
);
