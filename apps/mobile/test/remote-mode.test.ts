import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { CategoryId } from "@fidy/server/client";
import { Effect, Layer, Predicate, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HostFailure } from "../cli/host";
import { sendRemoteCommand } from "../cli/remote";
import { runBridge } from "../src/bridge/remote";
import {
  type AppCommand,
  type AppState,
  Login,
  Logout,
  Open,
  State,
} from "../src/commands/catalog";
import { DashboardSignedOut, OpenCategory, SelectPeriod } from "../src/features/dashboard/contract";
import { Inicio, Movimientos } from "../src/navigation/routes";
import { headlessApp, nativeHttpClient } from "../src/runtime";
import { localServer } from "./local-server";

const testBridgePort = 4198;

const restaurantes = Schema.decodeSync(CategoryId)("10000000-0000-4000-8000-000000000001");

const seedFullLedger = Effect.fn(function* (fixtures: string) {
  const client = yield* HttpClient.HttpClient;

  return yield* client.execute(
    HttpClientRequest.post(new URL("/seed", fixtures)).pipe(
      HttpClientRequest.bodyJsonUnsafe({ as: "alice", ledger: "full" })
    )
  );
});

const spendingLabels = ({ dashboard }: AppState): ReadonlyArray<string> =>
  Predicate.isTagged(dashboard, "Ready")
    ? dashboard.dashboard.sections
        .filter((section) => Predicate.isTagged(section, "Spending"))
        .flatMap((section) => section.groups.flatMap((group) => group.bars.map((bar) => bar.label)))
    : [];

it.layer(Layer.merge(BunServices.layer, nativeHttpClient), { excludeTestServices: true })(
  "fidy-app --remote against a running app",
  (it) => {
    it.effect("drives the app's own runtime through the development bridge", () =>
      Effect.gen(function* () {
        const server = yield* localServer;

        const services = yield* Layer.build(
          headlessApp({ apiOrigin: server.api, fixtureOrigin: server.fixtures })
        );

        yield* runBridge(`ws://127.0.0.1:${testBridgePort}`).pipe(
          Effect.provideContext(services),
          Effect.forkScoped
        );

        const remote = (
          command: AppCommand
        ): Effect.Effect<AppState, HostFailure, HttpClient.HttpClient> =>
          sendRemoteCommand(command, { fixtureOrigin: server.fixtures, port: testBridgePort });

        expect(yield* remote(State.make({}))).toMatchObject({
          route: Inicio.make({}),
          dashboard: DashboardSignedOut.make({}),
        });

        expect((yield* seedFullLedger(server.fixtures)).status).toBe(204);

        const signedIn = yield* remote(Login.make({ as: "alice" }));

        expect(signedIn).toMatchObject({
          session: { user: { id: server.users.alice } },
          dashboard: { period: "this-month", dashboard: { title: "Tablero" } },
        });
        expect(spendingLabels(signedIn)).toEqual([
          "Restaurantes",
          "Mercado",
          "Transporte",
          "Vivienda",
          "Servicios",
          "Entretenimiento",
        ]);

        expect(yield* remote(SelectPeriod.make({ period: "last-month" }))).toMatchObject({
          dashboard: { period: "last-month", dashboard: { title: "Tablero" } },
        });

        expect(yield* remote(OpenCategory.make({ category: restaurantes }))).toMatchObject({
          route: Movimientos.make({ category: restaurantes }),
        });

        expect(yield* remote(Open.make({ route: Movimientos.make({}) }))).toMatchObject({
          route: Movimientos.make({}),
        });

        expect(yield* remote(Logout.make({}))).toMatchObject({
          dashboard: DashboardSignedOut.make({}),
        });
      })
    );
  }
);
