import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import { Effect, Fiber, Layer, Predicate, Schedule } from "effect";
import { HttpClient } from "effect/http";
import type { HostFailure } from "../cli/host";
import { sendRemoteCommand } from "../cli/remote";
import { runBridge } from "../src/bridge/remote";
import { postToFixture } from "../src/commands/login-approval";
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

const guardedBridgePort = 4199;

const upgradeRequired = 426;

const firstEvent = (
  headers: Readonly<Record<string, string>>
): Effect.Effect<"message" | "close"> =>
  Effect.callback((resume) => {
    const socket = new WebSocket(`ws://127.0.0.1:${guardedBridgePort}`, { headers });

    socket.addEventListener("message", () => resume(Effect.succeed("message")));
    socket.addEventListener("close", () => resume(Effect.succeed("close")));

    return Effect.sync(() => socket.close());
  });

const restaurantes = categoryIds.restaurantes;

const seedFullLedger = Effect.fn(function* (fixtures: string) {
  return yield* postToFixture({
    client: yield* HttpClient.HttpClient,
    url: new URL("/seed", fixtures),
    body: { as: "alice", ledger: "full" },
  });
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

        yield* runBridge({ host: "127.0.0.1", port: testBridgePort }).pipe(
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

        expect(yield* seedFullLedger(server.fixtures)).toBe(true);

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
          route: Movimientos.make({ category: restaurantes, period: "last-month" }),
        });

        expect(yield* remote(Open.make({ route: Movimientos.make({}) }))).toMatchObject({
          route: Movimientos.make({}),
        });

        expect(yield* remote(Open.make({ route: Inicio.make({}) }))).toMatchObject({
          route: Inicio.make({}),
          dashboard: { period: "last-month", dashboard: { title: "Tablero" } },
        });

        expect(yield* remote(Logout.make({}))).toMatchObject({
          dashboard: DashboardSignedOut.make({}),
        });
      })
    );

    it.effect("refuses a bridge connection from a browser page", () =>
      Effect.gen(function* () {
        const server = yield* localServer;

        const pending = yield* Effect.forkChild(
          Effect.scoped(
            sendRemoteCommand(State.make({}), {
              fixtureOrigin: server.fixtures,
              port: guardedBridgePort,
            })
          )
        );

        yield* (yield* HttpClient.HttpClient).get(`http://127.0.0.1:${guardedBridgePort}`).pipe(
          Effect.filterOrFail((response) => response.status === upgradeRequired),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(yield* firstEvent({ origin: "https://attacker.example" })).toBe("close");
        expect(yield* firstEvent({})).toBe("message");

        yield* Fiber.interrupt(pending);
      })
    );
  }
);
