import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Option, Predicate, Ref } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { type FixtureName, LoginApproval } from "../src/commands/login-approval";
import { appCore } from "../src/composition";
import { DashboardSignedOut } from "../src/features/dashboard/contract";
import { DashboardModel } from "../src/features/dashboard/model";
import { Navigator } from "../src/navigation/navigator";
import { signedOut } from "../src/session/contract";
import { ApiOrigin, WebSessionOwner } from "../src/session/owner";
import { SecureStorage } from "../src/session/secure-storage";
import { type HeadlessApp, nativeHttpClient } from "../src/runtime";
import { type LocalServer, localServer } from "./local-server";

type Hold = Readonly<{ entered: Deferred.Deferred<void>; release: Deferred.Deferred<void> }>;

type Faults = Readonly<{ hold: Ref.Ref<Option.Option<Hold>>; rejected: Ref.Ref<boolean> }>;

const unavailableStatus = 503;

const pathOf = (url: string): string => new URL(url).pathname;

const revokedBearer = "A".repeat(43);

const faultyClient = ({ hold, rejected }: Faults): Layer.Layer<HttpClient.HttpClient> =>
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

          const held = yield* Ref.getAndSet(hold, Option.none());

          if (path === "/dashboard/view" && Option.isSome(held)) {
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

const loginAs = Effect.fn(function* (as: FixtureName) {
  const owner = yield* WebSessionOwner;
  const approval = yield* LoginApproval;

  return yield* owner.login((publicCode) => approval.approve(publicCode, as));
});

const faultyApp = Effect.gen(function* () {
  const server = yield* localServer;

  const faults: Faults = {
    hold: yield* Ref.make(Option.none<Hold>()),
    rejected: yield* Ref.make(false),
  };

  return { faults, services: yield* Layer.build(appWith(server, faults)) };
});

it.layer(BunServices.layer, { excludeTestServices: true })(
  "the Dashboard model across WebSession changes",
  (it) => {
    it.effect(
      "writes a Dashboard read that outlives its WebSession only to the retired session",
      () =>
        Effect.gen(function* () {
          const { faults, services } = yield* faultyApp;

          yield* Effect.gen(function* () {
            const owner = yield* WebSessionOwner;
            const dashboard = yield* DashboardModel;

            yield* loginAs("alice");
            yield* dashboard.reload;

            const hold: Hold = {
              entered: yield* Deferred.make<void>(),
              release: yield* Deferred.make<void>(),
            };

            yield* Ref.set(faults.hold, Option.some(hold));

            const late = yield* Effect.forkChild(dashboard.selectPeriod("last-month"));

            yield* Deferred.await(hold.entered);
            yield* owner.logout;
            yield* loginAs("bob");
            yield* Deferred.succeed(hold.release, undefined);
            yield* Fiber.join(late);

            expect(Predicate.isTagged(yield* dashboard.state, "Ready")).toBe(false);
            expect(yield* dashboard.reload).toMatchObject({
              period: "this-month",
              dashboard: { title: "Tablero" },
            });
          }).pipe(Effect.provideContext(services));
        })
    );

    it.effect("signs out on a Dashboard 401 even when the User read is unavailable", () =>
      Effect.gen(function* () {
        const { faults, services } = yield* faultyApp;

        yield* Effect.gen(function* () {
          const owner = yield* WebSessionOwner;
          const dashboard = yield* DashboardModel;
          const storage = yield* SecureStorage;

          yield* loginAs("alice");
          yield* Ref.set(faults.rejected, true);

          expect(yield* dashboard.reload).toEqual(DashboardSignedOut.make({}));
          expect(yield* owner.state).toEqual(signedOut);
          expect(Option.isNone(yield* storage.read)).toBe(true);
        }).pipe(Effect.provideContext(services));
      })
    );
  }
);
