import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { categoryIds } from "@fidy/server/client";
import {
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
import {
  type AppCommand,
  type AppState,
  ContinueWithWhatsApp,
  Login,
  Logout,
  Open,
  State,
} from "@/commands/catalog";
import { DashboardSignedOut, OpenCategory, SelectPeriod } from "@/features/dashboard/contract";
import { Inicio, Movimientos } from "@/navigation/routes";
import {
  Cancel,
  Cancelled,
  ProviderSheet,
  SheetDismissed,
  WaitingForWhatsApp,
  choosingLogin,
} from "@/features/authentication/contract";
import { AuthenticationModel } from "@/features/authentication/model";
import { headlessApp, nativeHttpClient } from "@/runtime";
import { localApp } from "./local-app";
import { localServer } from "./local-server";
import { pairingProxy, redeemPath } from "./pairing-proxy";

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

const whatsAppBridgePort = 4196;

const abandonedWhatsAppBridgePort = 4195;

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

const leaveAtApproval = (
  port: number,
  command: AppCommand
): Effect.Effect<unknown, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const started = { sent: false };

      return Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch: (request, bun) => (bun.upgrade(request) ? undefined : new Response(null)),
        websocket: {
          open: (socket) => {
            if (started.sent) return socket.close();

            started.sent = true;
            socket.send(encodeToApp(Run.make({ command })));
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

const dismissingSheet = ProviderSheet.of({ open: () => Effect.succeed(SheetDismissed.make({})) });

const bridgedApp = Effect.fn(function* (port: number) {
  const server = yield* localServer;

  const services = yield* Layer.build(
    headlessApp({ apiOrigin: server.api, fixtureOrigin: server.fixtures })
  );

  yield* runBridge({
    host: "127.0.0.1",
    port,
    fixtureOrigin: server.fixtures,
  }).pipe(
    Effect.provideContext(services),
    Effect.provideService(ProviderSheet, dismissingSheet),
    Effect.forkScoped
  );

  const remote = (
    command: AppCommand
  ): Effect.Effect<AppState, HostFailure, HttpClient.HttpClient> =>
    sendRemoteCommand(command, { fixtureOrigin: server.fixtures, port });

  return { server, remote };
});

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

it.layer(Layer.merge(BunServices.layer, nativeHttpClient), { excludeTestServices: true })(
  "fidy-app --remote against a running app",
  (it) => {
    it.effect("drives the app's own runtime through the development bridge", () =>
      Effect.gen(function* () {
        const { server, remote } = yield* bridgedApp(testBridgePort);

        expect(yield* remote(State.make({}))).toMatchObject({
          route: Inicio.make({}),
          dashboard: DashboardSignedOut.make({}),
        });

        expect(yield* seedFullLedger(server.fixtures)).toBe(true);

        const signedIn = yield* remote(Login.make({ as: "alice" }));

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

        expect(yield* remote(SelectPeriod.make({ period: "last-month" }))).toMatchObject({
          dashboard: { period: "last-month", summary: {} },
        });

        expect(yield* remote(OpenCategory.make({ category: restaurantes }))).toMatchObject({
          route: Movimientos.make({ category: restaurantes, period: "last-month" }),
        });

        expect(yield* remote(Open.make({ route: Movimientos.make({}) }))).toMatchObject({
          route: Movimientos.make({}),
        });

        expect(yield* remote(Open.make({ route: Inicio.make({}) }))).toMatchObject({
          route: Inicio.make({}),
          dashboard: { period: "last-month", summary: {} },
        });

        expect(yield* remote(Logout.make({}))).toMatchObject({
          dashboard: DashboardSignedOut.make({}),
        });
      })
    );

    it.effect("drives the WhatsApp login through the development bridge", () =>
      Effect.gen(function* () {
        const { server, remote } = yield* bridgedApp(whatsAppBridgePort);

        const waiting = yield* remote(ContinueWithWhatsApp.make({ as: "dismiss" }));

        expect(Schema.is(WaitingForWhatsApp)(waiting.authentication)).toBe(true);

        expect(yield* remote(Cancel.make({}))).toMatchObject({
          authentication: { notice: Cancelled.make({}) },
        });

        expect(yield* remote(ContinueWithWhatsApp.make({ as: "bob" }))).toMatchObject({
          session: { user: { id: server.users.bob } },
          authentication: choosingLogin,
        });
      })
    );

    it.effect("interrupts a login waiting on approval when the remote client leaves", () =>
      Effect.gen(function* () {
        const server = yield* localServer;

        yield* leaveAtApproval(abandonedBridgePort, Login.make({ as: "alice" }));

        const services = yield* Layer.build(
          headlessApp({ apiOrigin: server.api, fixtureOrigin: server.fixtures })
        );

        yield* runBridge({
          host: "127.0.0.1",
          port: abandonedBridgePort,
          fixtureOrigin: server.fixtures,
        }).pipe(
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

    it.effect("a WhatsApp login keeps asking the server after the remote client leaves", () =>
      Effect.gen(function* () {
        const server = yield* localServer;
        const proxy = yield* pairingProxy(server.api);
        const inApp = yield* localApp({ api: proxy.api, fixtures: server.fixtures });
        const redeeming = yield* proxy.askedNext(redeemPath, (forwarded) => forwarded);

        yield* leaveAtApproval(
          abandonedWhatsAppBridgePort,
          ContinueWithWhatsApp.make({ as: "alice" })
        );

        yield* runBridge({
          host: "127.0.0.1",
          port: abandonedWhatsAppBridgePort,
          fixtureOrigin: server.fixtures,
        }).pipe(Effect.provideService(ProviderSheet, dismissingSheet), inApp, Effect.forkScoped);

        yield* redeeming.asked;

        const state = yield* inApp(AuthenticationModel.use((model) => model.state));

        expect(Schema.is(WaitingForWhatsApp)(state)).toBe(true);
      })
    );

    it.effect("refuses browser pages and approvals outside a login", () =>
      Effect.gen(function* () {
        const server = yield* localServer;

        const pending = yield* sendRemoteCommand(State.make({}), {
          fixtureOrigin: server.fixtures,
          port: guardedBridgePort,
        }).pipe(Effect.scoped, Effect.forkChild);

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
