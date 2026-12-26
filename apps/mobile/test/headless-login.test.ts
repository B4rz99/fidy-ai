import { categoryIds } from "@fidy/server/client";
import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Option, Path, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type AppState, Login, Logout, State, runCommand } from "@/commands/catalog";
import { DashboardSignedOut, FeedSignedOut } from "@/features/dashboard/contract";
import { Editing, Recorded, emptyDraft } from "@/features/quick-record/contract";
import { Inicio } from "@/navigation/routes";
import type { AppLockState } from "@/features/app-lock/contract";
import { choosingLogin } from "@/features/authentication/contract";
import { SignedIn, SignedInUser, signedOut } from "@/session/contract";
import { WebSessionOwner, sessionAtom } from "@/session/owner";
import { nativeHttpClient } from "@/runtime";
import { endOnServer, localApp, storedBearer, userStatus } from "./local-app";
import { type LocalServer, LocalServerProcess, localServer } from "./local-server";
import { CommandReply } from "../cli/host";

const CommandOutput = Schema.fromJsonString(CommandReply);

const unlockUnavailable: AppLockState = {
  screen: "App",
  kind: "face-id",
  protection: "Unavailable",
  covered: false,
  asking: false,
  loggingOut: false,
};

const Projection = Schema.fromJsonString(Schema.Unknown);

type CommandResult = Readonly<{ code: number; output: Option.Option<typeof CommandReply.Type> }>;

const fixtureUser = (id: string): typeof SignedIn.Type =>
  SignedIn.make({
    user: Schema.decodeSync(SignedInUser)({
      id,
      serviceMarket: "CO",
      locale: "es-CO",
      timeZone: "America/Bogota",
    }),
  });

type AppEnv = Readonly<{ FIDY_APP_API_ORIGIN: string; FIDY_APP_FIXTURE_ORIGIN: string }>;

const appEnv = (server: LocalServer): AppEnv => ({
  FIDY_APP_API_ORIGIN: server.api,
  FIDY_APP_FIXTURE_ORIGIN: server.fixtures,
});

const fidyApp = Effect.fn(function* (
  server: LocalServer,
  socket: string,
  args: ReadonlyArray<string>
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const cli = path.resolve(import.meta.dirname, "../cli/main.ts");

  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [cli, ...args, "--socket", socket], {
      env: appEnv(server),
      extendEnv: true,
      forceKillAfter: "5 seconds",
    })
  );

  const text = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
  const code = yield* child.exitCode;

  const output =
    text === ""
      ? Option.none()
      : Option.some(yield* Schema.decodeEffect(CommandOutput)(text.trim()));

  return { code, output } satisfies CommandResult;
}, Effect.scoped);

const succeeded = (state: AppState): CommandResult => ({ code: 0, output: Option.some(state) });

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("headless fidy-app against the local server", (it) => {
  it.effect("login --as alice holds the bearer only in secure storage and logout retires it", () =>
    Effect.gen(function* () {
      const server = yield* localServer;
      const inApp = yield* localApp(server);

      const signedIn = yield* inApp(runCommand(Login.make({ as: "alice" })));

      expect(signedIn.session).toEqual(fixtureUser(server.users.alice));

      const stored = yield* inApp(storedBearer);
      const bearer = stored.pipe(Option.getOrThrow, Redacted.value);
      const registry = yield* inApp(WebSessionOwner.use((owner) => owner.registry));

      const projected = yield* Schema.encodeEffect(Projection)({
        signedIn,
        atom: registry.get(sessionAtom),
      });

      expect(projected).not.toContain(bearer);
      expect(yield* userStatus(server, bearer)).toBe(200);

      const again = yield* inApp(runCommand(Login.make({ as: "alice" }))).pipe(Effect.flip);

      expect(again.reason).toBe("AlreadySignedIn");

      const afterLogout = yield* inApp(runCommand(Logout.make({})));

      expect(afterLogout.session).toEqual(signedOut);
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
      expect(() => registry.get(sessionAtom)).toThrow(/disposed/u);

      const fresh = yield* inApp(WebSessionOwner.use((owner) => owner.registry));

      expect(fresh.get(sessionAtom)).toEqual(signedOut);
      expect(yield* userStatus(server, bearer)).toBe(401);
    }).pipe(Effect.scoped)
  );

  it.effect("state retires a session the server already ended", () =>
    Effect.gen(function* () {
      const server = yield* localServer;
      const inApp = yield* localApp(server);

      yield* inApp(runCommand(Login.make({ as: "alice" })));

      const stored = yield* inApp(storedBearer);
      const bearer = stored.pipe(Option.getOrThrow, Redacted.value);

      yield* endOnServer(server, bearer);

      expect((yield* inApp(runCommand(State.make({})))).session).toEqual(signedOut);
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("separate fidy-app commands share one host runtime", () =>
    Effect.gen(function* () {
      const server = yield* localServer;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const socket = path.join(yield* fs.makeTempDirectoryScoped(), "host.sock");
      const cli = path.resolve(import.meta.dirname, "../cli/main.ts");

      const host = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [cli, "host", "--socket", socket], {
          env: appEnv(server),
          extendEnv: true,
          forceKillAfter: "5 seconds",
        })
      );

      const listening = yield* host.stderr.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line === `fidy-app host listening on ${socket}`),
        Stream.runHead
      );

      expect(Option.isSome(listening)).toBe(true);

      const loggedOut = succeeded({
        session: signedOut,
        authentication: choosingLogin,
        lock: unlockUnavailable,
        route: Inicio.make({}),
        dashboard: DashboardSignedOut.make({}),
        feed: FeedSignedOut.make({}),
        focusedBars: {},
        quickRecord: {
          draft: emptyDraft,
          opened: Option.none(),
          progress: Editing.make({}),
          confirmations: 0,
          pending: [],
          categories: [],
          categoriesFailed: false,
        },
        openedPage: Option.none(),
      });

      const loggedIn = {
        code: 0,
        output: Option.some({
          session: fixtureUser(server.users.bob),
          authentication: choosingLogin,
          route: Inicio.make({}),
          dashboard: { period: "this-month", summary: { currencies: [] } },
          feed: { rows: [] },
        }),
      };

      expect(yield* fidyApp(server, socket, ["state"])).toEqual(loggedOut);
      expect(yield* fidyApp(server, socket, ["login", "--as", "bob"])).toMatchObject(loggedIn);
      expect(yield* fidyApp(server, socket, ["state"])).toMatchObject(loggedIn);

      const { restaurantes } = categoryIds;
      const details = ["--day", "2026-12-20", "--category", restaurantes, "--notes", "Con Laura"];

      expect(
        yield* fidyApp(server, socket, [
          "draft",
          "--direction",
          "inflow",
          "--amount",
          "45000,5",
          ...details,
        ])
      ).toMatchObject({
        code: 0,
        output: Option.some({
          quickRecord: {
            draft: {
              direction: "inflow",
              amount: "45.000,5",
              day: Option.some("2026-12-20"),
              category: Option.some(restaurantes),
              notes: "Con Laura",
            },
          },
        }),
      });
      expect(
        yield* fidyApp(server, socket, ["draft", "--day", "today", "--category", "automatic"])
      ).toMatchObject({
        output: Option.some({
          quickRecord: {
            draft: { amount: "45.000,5", day: Option.none(), category: Option.none() },
          },
        }),
      });
      expect(yield* fidyApp(server, socket, ["detail", "price"])).toMatchObject({ code: 2 });
      expect(yield* fidyApp(server, socket, ["draft", "--amount", "45.5"])).toMatchObject({
        code: 2,
      });
      expect(yield* fidyApp(server, socket, ["record"])).toMatchObject({
        output: Option.some({
          quickRecord: { draft: emptyDraft, progress: Recorded.make({}), confirmations: 1 },
        }),
      });
      yield* fidyApp(server, socket, ["state"]).pipe(
        Effect.repeat({
          until: ({ output }) =>
            Option.exists(
              output,
              (reply) => "quickRecord" in reply && reply.quickRecord.pending.length === 0
            ),
        })
      );
      expect(yield* fidyApp(server, socket, ["refresh"])).toMatchObject({
        output: Option.some({
          feed: { rows: [{ amount: "COP 45.000,50", direction: "inflow" }] },
        }),
      });
      expect(yield* fidyApp(server, socket, ["retry-recording"])).toMatchObject({
        output: Option.some({ quickRecord: { confirmations: 1, pending: [] } }),
      });
      expect(yield* fidyApp(server, socket, ["logout"])).toEqual(loggedOut);
      expect(yield* fidyApp(server, socket, ["recover"])).toMatchObject({
        code: 0,
        output: Option.some({
          authentication: choosingLogin,
          openedPage: Option.some("https://app.fidyapp.com/login"),
        }),
      });

      expect(yield* fidyApp(server, socket, ["login", "--as", "mallory"])).toEqual({
        code: 1,
        output: Option.some({ error: "ApprovalRefused" }),
      });
    }).pipe(Effect.scoped)
  );
});
