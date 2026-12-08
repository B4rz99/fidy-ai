import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Option, Ref } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Login, Logout, State, runCommand } from "../src/commands/catalog";
import { LoginApproval } from "../src/commands/login-approval";
import { appCore } from "../src/composition";
import {
  DashboardFailed,
  DashboardSignedOut,
  SelectPeriod,
} from "../src/features/dashboard/contract";
import { Navigator } from "../src/navigation/navigator";
import { signedOut } from "../src/session/contract";
import { ApiOrigin } from "../src/session/owner";
import { SecureStorage } from "../src/session/secure-storage";
import { type HeadlessApp, nativeHttpClient } from "../src/runtime";
import { type LocalServer, localServer } from "./local-server";

type Hold = Readonly<{
  path: string;
  entered: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
}>;

type Faults = Readonly<{
  hold: Ref.Ref<Option.Option<Hold>>;
  rejected: Ref.Ref<boolean>;
  unavailable: Ref.Ref<boolean>;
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
}: Faults): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (base) =>
      HttpClient.transform(base, (response, request) =>
        Effect.gen(function* () {
          const path = pathOf(request.url);

          if (yield* Ref.get(rejected)) {
            if (path === "/dashboard/view") {
              return yield* base.execute(HttpClientRequest.bearerToken(request, revokedBearer));
            }

            if (path === "/user") {
              return HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: unavailableStatus })
              );
            }
          }

          if (path === "/dashboard/view" && (yield* Ref.get(unavailable))) {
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
      )
    )
  ).pipe(Layer.provide(nativeHttpClient));

const appWith = (server: LocalServer, faults: Faults): Layer.Layer<HeadlessApp> =>
  appCore.pipe(
    Layer.provideMerge(Navigator.memory),
    Layer.provideMerge(LoginApproval.layer(server.fixtures)),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(faultyClient(faults)),
    Layer.provide(Layer.succeed(ApiOrigin, server.api))
  );

const faultyApp = Effect.gen(function* () {
  const server = yield* localServer;

  const faults: Faults = {
    hold: yield* Ref.make(Option.none<Hold>()),
    rejected: yield* Ref.make(false),
    unavailable: yield* Ref.make(false),
  };

  return { faults, users: server.users, services: yield* Layer.build(appWith(server, faults)) };
});

it.layer(BunServices.layer, { excludeTestServices: true })(
  "the Dashboard across WebSession changes",
  (it) => {
    it.effect(
      "writes a Dashboard read that outlives its WebSession only to the retired session",
      () =>
        Effect.gen(function* () {
          const { faults, services, users } = yield* faultyApp;

          yield* Effect.gen(function* () {
            yield* runCommand(Login.make({ as: "alice" }));

            const hold: Hold = {
              path: "/dashboard/view",
              entered: yield* Deferred.make<void>(),
              release: yield* Deferred.make<void>(),
            };

            yield* Ref.set(faults.hold, Option.some(hold));

            const late = yield* Effect.forkChild(
              runCommand(SelectPeriod.make({ period: "last-month" }))
            );

            yield* Deferred.await(hold.entered);
            yield* runCommand(Logout.make({}));
            yield* runCommand(Login.make({ as: "bob" }));
            yield* Deferred.succeed(hold.release, undefined);
            yield* Fiber.join(late);

            const state = yield* runCommand(State.make({}));

            expect(state.session).toMatchObject({ user: { id: users.bob } });
            expect(state.dashboard).toMatchObject({
              period: "this-month",
              dashboard: { title: "Tablero" },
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

    it.effect("keeps the WebSession when a Dashboard read fails for another reason", () =>
      Effect.gen(function* () {
        const { faults, services, users } = yield* faultyApp;

        yield* Effect.gen(function* () {
          yield* runCommand(Login.make({ as: "alice" }));
          yield* Ref.set(faults.unavailable, true);

          const state = yield* runCommand(SelectPeriod.make({ period: "last-month" }));

          expect(state.session).toMatchObject({ user: { id: users.alice } });
          expect(state.dashboard).toEqual(DashboardFailed.make({ period: "last-month" }));
        }).pipe(Effect.provideContext(services));
      })
    );
  }
);
