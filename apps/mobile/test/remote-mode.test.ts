import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import {
  type Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schedule,
  Schema,
  type Scope,
  Tracer,
} from "effect";
import { HttpClient } from "effect/http";
import type { HostFailure } from "../cli/host";
import { sendRemoteCommand } from "../cli/remote";
import { Approve, FromAppFrame, Run, ToAppFrame } from "@/bridge/protocol";
import { runBridge } from "@/bridge/remote";
import { postToFixture } from "@/commands/login-approval.fixture";
import { type AppCommand, type AppState, Login, Logout, Open, State } from "@/commands/catalog";
import { DashboardSignedOut, OpenCategory, SelectPeriod } from "@/features/dashboard/contract";
import { Inicio, Movimientos } from "@/navigation/routes";
import { ProviderSheet, SheetDismissed } from "@/features/authentication/contract";
import { type HeadlessApp, headlessApp, nativeHttpClient } from "@/runtime";
import { type LocalServer, localServer, perTestFixture, useLocalServer } from "./local-server";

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

const encodeFromApp = Schema.encodeSync(FromAppFrame);

const decodeFromApp = Schema.decodeUnknownOption(FromAppFrame);

const encodeToApp = Schema.encodeSync(ToAppFrame);

const fixturePublicCode = Schema.decodeSync(Approve.fields.publicCode)("BCDF-GHJK");

const abandonedBridgePort = 4197;

const endedSpans: Array<Readonly<{ name: string; exit: Exit.Exit<unknown, unknown> }>> = [];

const recordingTracer = Tracer.make({
  span: (options) => {
    const span = new Tracer.NativeSpan(options);
    const end = span.end.bind(span);

    span.end = (endTime, exit): void => {
      endedSpans.push({ name: span.name, exit });
      end(endTime, exit);
    };

    return span;
  },
});

const isLoginSpan = (span: (typeof endedSpans)[number]): boolean =>
  span.name === "WebSessionOwner.login";

const endedLogin = Effect.sync(() => endedSpans.find(isLoginSpan));

const abandonLoginAtApproval = Effect.acquireRelease(
  Effect.sync(() => {
    const started = { sent: false };

    return Bun.serve({
      hostname: "127.0.0.1",
      port: abandonedBridgePort,
      fetch: (request, bun) => (bun.upgrade(request) ? undefined : new Response(null)),
      websocket: {
        open: (socket) => {
          if (started.sent) return socket.close();

          started.sent = true;
          socket.send(encodeToApp(Run.make({ command: Login.make({ as: "alice" }) })));
        },
        message: (socket, data) => {
          if (Option.exists(decodeFromApp(String(data)), Predicate.isTagged("Approve"))) {
            socket.close();
          }
        },
      },
    });
  }),
  (server) =>
    Effect.tryPromise(() => server.stop(true)).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("The abandoning client did not stop cleanly", cause)
      )
    )
);

const approvalOutsideLogin: Effect.Effect<"message" | "close"> = Effect.callback((resume) => {
  const socket = new WebSocket(`ws://127.0.0.1:${guardedBridgePort}`);

  socket.addEventListener("message", () =>
    socket.send(encodeFromApp(Approve.make({ publicCode: fixturePublicCode, as: "alice" })))
  );
  socket.addEventListener("close", () => resume(Effect.succeed("close")));

  return Effect.sync(() => socket.close());
});

const restaurantes = categoryIds.restaurantes;

const seedFullLedger = Effect.fn(function* (fixtures: string) {
  return yield* postToFixture({
    client: yield* HttpClient.HttpClient,
    url: new URL("/seed", fixtures),
    body: { as: "alice", ledger: "full" },
  }).pipe(Effect.as(true));
});

type HeadlessFixture = Readonly<{
  server: LocalServer;
  services: Context.Context<HeadlessApp>;
}>;

const useHeadlessApp = (): Effect.Effect<HeadlessFixture> =>
  perTestFixture(
    Effect.gen(function* () {
      const server = yield* localServer;

      return {
        server,
        services: yield* Layer.build(
          headlessApp({ apiOrigin: server.api, fixtureOrigin: server.fixtures })
        ),
      };
    })
  );

type RemoteSession = Readonly<{
  server: LocalServer;
  loggedOut: AppState;
  signedIn: AppState;
  selected: AppState;
  category: AppState;
  movements: AppState;
  home: AppState;
  loggedOutAgain: AppState;
}>;

const useSeededRemoteSession = (): Effect.Effect<RemoteSession> =>
  perTestFixture(
    Effect.gen(function* () {
      const server = yield* localServer;

      const services = yield* Layer.build(
        headlessApp({ apiOrigin: server.api, fixtureOrigin: server.fixtures })
      );

      yield* seedFullLedger(server.fixtures).pipe(Effect.provideContext(services));

      yield* runBridge({ host: "127.0.0.1", port: testBridgePort }).pipe(
        Effect.provideContext(services),
        Effect.provideService(ProviderSheet, dismissingSheet),
        Effect.forkScoped
      );

      const remote = (command: AppCommand): Effect.Effect<AppState, HostFailure, Scope.Scope> =>
        sendRemoteCommand(command, {
          fixtureOrigin: server.fixtures,
          port: testBridgePort,
        }).pipe(Effect.provideContext(services));

      return {
        server,
        loggedOut: yield* remote(State.make({})),
        signedIn: yield* remote(Login.make({ as: "alice" })),
        selected: yield* remote(SelectPeriod.make({ period: "last-month" })),
        category: yield* remote(OpenCategory.make({ category: restaurantes })),
        movements: yield* remote(Open.make({ route: Movimientos.make({}) })),
        home: yield* remote(Open.make({ route: Inicio.make({}) })),
        loggedOutAgain: yield* remote(Logout.make({})),
      };
    }).pipe(Effect.orDie)
  );

const dismissingSheet = ProviderSheet.of({ open: () => Effect.succeed(SheetDismissed.make({})) });

const spendingLabels = ({ dashboard }: AppState): ReadonlyArray<string> =>
  Predicate.isTagged(dashboard, "Ready")
    ? dashboard.summary.currencies.flatMap((currency) =>
        currency.bars.map((bar) => bar.category.label)
      )
    : [];

const counterparties = ({ feed }: AppState): ReadonlyArray<string> =>
  Predicate.isTagged(feed, "Ready")
    ? feed.rows.flatMap((row) => Option.toArray(row.counterparty))
    : [];

const remoteLayer = Layer.merge(BunServices.layer, nativeHttpClient);

it.layer(remoteLayer, { excludeTestServices: true })(
  "fidy-app --remote against a running app with the full ledger seeded",
  (it) => {
    useLocalServer();
    const remoteSession = useSeededRemoteSession();

    it.effect("drives the app's own runtime through the development bridge", () =>
      Effect.gen(function* () {
        const { server, loggedOut, signedIn, selected, category, movements, home, loggedOutAgain } =
          yield* remoteSession;

        expect(loggedOut).toMatchObject({
          route: Inicio.make({}),
          dashboard: DashboardSignedOut.make({}),
        });

        expect(signedIn).toMatchObject({
          session: { user: { id: server.users.alice } },
          dashboard: { period: "this-month", summary: {} },
        });
        expect(spendingLabels(signedIn)).toEqual([
          "Vivienda",
          "Mercado",
          "Restaurantes",
          "Servicios",
          "Entretenimiento",
          "Transporte",
        ]);
        expect(counterparties(signedIn)).toEqual([
          "Acme S.A.",
          "El Corral",
          "Crepes & Waffles",
          "Éxito",
          "Cabify",
          "Arriendo",
          "Claro",
          "Cine Colombia",
        ]);

        expect(selected).toMatchObject({
          dashboard: { period: "last-month", summary: {} },
        });

        expect(category).toMatchObject({
          route: Movimientos.make({ category: restaurantes, period: "last-month" }),
        });

        expect(movements).toMatchObject({
          route: Movimientos.make({}),
        });

        expect(home).toMatchObject({
          route: Inicio.make({}),
          dashboard: { period: "last-month", summary: {} },
        });

        expect(loggedOutAgain).toMatchObject({
          dashboard: DashboardSignedOut.make({}),
        });
      })
    );
  }
);

it.layer(remoteLayer, { excludeTestServices: true })(
  "fidy-app --remote against a running app without seeded ledger state",
  (it) => {
    useLocalServer();
    const app = useHeadlessApp();

    it.effect("interrupts a login waiting on approval when the remote client leaves", () =>
      Effect.gen(function* () {
        const { services } = yield* app;

        yield* abandonLoginAtApproval;

        yield* runBridge({ host: "127.0.0.1", port: abandonedBridgePort }).pipe(
          Effect.provideContext(services),
          Effect.provideService(ProviderSheet, dismissingSheet),
          Effect.provideService(Tracer.Tracer, recordingTracer),
          Effect.forkScoped
        );

        yield* endedLogin.pipe(
          Effect.filterOrFail(Predicate.isNotUndefined),
          Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") }),
          Effect.map(({ exit }) => expect(Exit.hasInterrupts(exit)).toBe(true))
        );
      })
    );

    it.effect("refuses browser pages and approvals outside a login", () =>
      Effect.gen(function* () {
        const { server } = yield* app;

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
        expect(yield* firstEvent({ origin: `http://attacker.example:${guardedBridgePort}` })).toBe(
          "close"
        );
        expect(yield* approvalOutsideLogin).toBe("close");

        yield* Fiber.interrupt(pending);
      })
    );
  }
);
