import {
  type CategoryId,
  type DashboardPeriod,
  FidyApi,
  TokenAuthorizationClientAnonymousLive,
} from "@fidy/server/client";
import { Context, Effect, Layer, Match, Predicate, Semaphore } from "effect";
import { HttpApiClient } from "effect/http-api";
import { Atom } from "effect/reactivity";
import { Movimientos } from "../../navigation/routes";
import { Navigator } from "../../navigation/navigator";
import { ApiOrigin, WebSessionOwner, sessionAtom } from "../../session/owner";
import { BearerTransport } from "../../transport/http";
import {
  DashboardFailed,
  DashboardLoading,
  DashboardReady,
  DashboardSignedOut,
  type DashboardState,
  currentPeriod,
} from "./contract";
import { presentDashboard } from "./presentation";

export const dashboardAtom = Atom.make<DashboardState>(DashboardSignedOut.make({})).pipe(
  Atom.keepAlive
);

const isUnauthenticated = (failure: unknown): boolean =>
  Predicate.isTagged(failure, "Unauthenticated");

const selectedPeriod = (state: DashboardState): DashboardPeriod =>
  Match.value(state).pipe(
    Match.tag("SignedOut", () => currentPeriod),
    Match.orElse(({ period }) => period)
  );

const isSettled = (state: DashboardState): boolean =>
  Predicate.isTagged(state, "Ready") || Predicate.isTagged(state, "Loading");

const makeDashboardClient = Effect.gen(function* () {
  const transport = yield* BearerTransport;
  const authorization = yield* Layer.build(TokenAuthorizationClientAnonymousLive);

  return yield* HttpApiClient.group(FidyApi, {
    group: "dashboard",
    httpClient: transport.client,
    baseUrl: yield* ApiOrigin,
  }).pipe(Effect.provideContext(authorization));
});

export class DashboardModel extends Context.Service<
  DashboardModel,
  {
    readonly state: Effect.Effect<DashboardState>;
    readonly ensureLoaded: Effect.Effect<DashboardState>;
    readonly reload: Effect.Effect<DashboardState>;
    readonly selectPeriod: (period: DashboardPeriod) => Effect.Effect<DashboardState>;
    readonly openCategory: (category: CategoryId) => Effect.Effect<void>;
  }
>()("@fidy/mobile/features/dashboard/model/DashboardModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const navigator = yield* Navigator;
    const client = yield* makeDashboardClient;
    const serial = yield* Semaphore.make(1);

    const project = (state: DashboardState): Effect.Effect<DashboardState> =>
      Effect.map(owner.registry, (registry) => {
        registry.set(dashboardAtom, state);

        return state;
      });

    const state = Effect.map(owner.registry, (registry) => registry.get(dashboardAtom)).pipe(
      Effect.withSpan("DashboardModel.state")
    );

    const load = (period: DashboardPeriod): Effect.Effect<DashboardState> =>
      Effect.gen(function* () {
        const registry = yield* owner.registry;

        if (Predicate.isTagged(registry.get(sessionAtom), "SignedOut")) {
          return yield* project(DashboardSignedOut.make({}));
        }

        yield* project(DashboardLoading.make({ period }));

        return yield* client.getDashboardView({ query: { period } }).pipe(
          Effect.catchTag("DashboardUninitialized", () =>
            Effect.andThen(
              client.initializeDashboard(),
              client.getDashboardView({ query: { period } })
            )
          ),
          Effect.flatMap(({ data }) =>
            project(DashboardReady.make({ period, dashboard: presentDashboard(data) }))
          ),
          Effect.catchIf(isUnauthenticated, () =>
            Effect.andThen(owner.state, project(DashboardSignedOut.make({})))
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Dashboard read failed", cause).pipe(
              Effect.andThen(project(DashboardFailed.make({ period })))
            )
          )
        );
      }).pipe(Semaphore.withPermits(serial, 1), Effect.withSpan("DashboardModel.load"));

    return DashboardModel.of({
      state,
      ensureLoaded: Effect.filterOrElse(state, isSettled, (current) =>
        load(selectedPeriod(current))
      ).pipe(Effect.withSpan("DashboardModel.ensureLoaded")),
      reload: Effect.flatMap(state, (current) => load(selectedPeriod(current))).pipe(
        Effect.withSpan("DashboardModel.reload")
      ),
      selectPeriod: load,
      openCategory: (category) =>
        navigator
          .open(Movimientos.make({ category }))
          .pipe(Effect.withSpan("DashboardModel.openCategory")),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
