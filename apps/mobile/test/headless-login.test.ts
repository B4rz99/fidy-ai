import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import {
  type Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type AppState, Login, Logout, State, runCommand } from "@/commands/catalog";
import { DashboardSignedOut, FeedSignedOut } from "@/features/dashboard/contract";
import { Inicio } from "@/navigation/routes";
import { choosingLogin } from "@/features/authentication/contract";
import { SignedIn, SignedInUser, signedOut } from "@/session/contract";
import { WebSessionOwner, sessionAtom } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { type HeadlessApp, type HeadlessConfig, headlessApp, nativeHttpClient } from "@/runtime";
import { type LocalServer, localServer, perTestFixture, useLocalServer } from "./local-server";
import { CommandReply } from "../cli/host";

const CommandOutput = Schema.fromJsonString(CommandReply);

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

const statusOf = Effect.fn(function* (server: LocalServer, bearer: string) {
  const client = yield* HttpClient.HttpClient;

  const response = yield* client.execute(
    HttpClientRequest.get(new URL("/user", server.api)).pipe(HttpClientRequest.bearerToken(bearer))
  );

  return response.status;
});

const configOf = (server: LocalServer): HeadlessConfig => ({
  apiOrigin: server.api,
  fixtureOrigin: server.fixtures,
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
        services: yield* Layer.build(headlessApp(configOf(server))),
      };
    })
  );

it.layer(Layer.merge(BunServices.layer, nativeHttpClient), { excludeTestServices: true })(
  "headless fidy-app against the local server",
  (it) => {
    useLocalServer();
    const app = useHeadlessApp();

    it.effect(
      "login --as alice holds the bearer only in secure storage and logout retires it",
      () =>
        Effect.gen(function* () {
          const { server, services } = yield* app;

          const inApp = <A, E>(effect: Effect.Effect<A, E, HeadlessApp>): Effect.Effect<A, E> =>
            Effect.provideContext(effect, services);

          const signedIn = yield* inApp(runCommand(Login.make({ as: "alice" })));

          expect(signedIn.session).toEqual(fixtureUser(server.users.alice));

          const stored = yield* inApp(SecureStorage.use((storage) => storage.read));
          const bearer = stored.pipe(Option.getOrThrow, Redacted.value);
          const registry = yield* inApp(WebSessionOwner.use((owner) => owner.registry));

          const projected = yield* Schema.encodeEffect(Projection)({
            signedIn,
            atom: registry.get(sessionAtom),
          });

          expect(projected).not.toContain(bearer);
          expect(yield* statusOf(server, bearer)).toBe(200);

          const again = yield* inApp(runCommand(Login.make({ as: "alice" }))).pipe(Effect.flip);

          expect(again.reason).toBe("AlreadySignedIn");

          const afterLogout = yield* inApp(runCommand(Logout.make({})));

          expect(afterLogout.session).toEqual(signedOut);
          expect(Option.isNone(yield* inApp(SecureStorage.use((storage) => storage.read)))).toBe(
            true
          );
          expect(() => registry.get(sessionAtom)).toThrow(/disposed/u);

          const fresh = yield* inApp(WebSessionOwner.use((owner) => owner.registry));

          expect(fresh.get(sessionAtom)).toEqual(signedOut);
          expect(yield* statusOf(server, bearer)).toBe(401);
        }).pipe(Effect.scoped)
    );

    it.effect("state retires a session the server already ended", () =>
      Effect.gen(function* () {
        const { server, services } = yield* app;

        const inApp = <A, E>(effect: Effect.Effect<A, E, HeadlessApp>): Effect.Effect<A, E> =>
          Effect.provideContext(effect, services);

        yield* inApp(runCommand(Login.make({ as: "alice" })));

        const stored = yield* inApp(SecureStorage.use((storage) => storage.read));
        const bearer = stored.pipe(Option.getOrThrow, Redacted.value);
        const client = yield* HttpClient.HttpClient;

        const revoked = yield* client.execute(
          HttpClientRequest.post(new URL("/app/session/logout", server.api)).pipe(
            HttpClientRequest.bearerToken(bearer)
          )
        );

        expect(revoked.status).toBe(204);
        expect((yield* inApp(runCommand(State.make({})))).session).toEqual(signedOut);
        expect(Option.isNone(yield* inApp(SecureStorage.use((storage) => storage.read)))).toBe(
          true
        );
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

        yield* spawner.spawn(
          ChildProcess.make(process.execPath, [cli, "host", "--socket", socket], {
            env: appEnv(server),
            extendEnv: true,
            forceKillAfter: "5 seconds",
          })
        );

        yield* fs.exists(socket).pipe(
          Effect.filterOrFail((exists) => exists),
          Effect.retry(Schedule.spaced("50 millis").pipe(Schedule.upTo({ duration: "20 seconds" })))
        );

        const loggedOut = succeeded({
          session: signedOut,
          authentication: choosingLogin,
          route: Inicio.make({}),
          dashboard: DashboardSignedOut.make({}),
          feed: FeedSignedOut.make({}),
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
        expect(yield* fidyApp(server, socket, ["logout"])).toEqual(loggedOut);

        expect(yield* fidyApp(server, socket, ["login", "--as", "mallory"])).toEqual({
          code: 1,
          output: Option.some({ error: "ApprovalRefused" }),
        });
      }).pipe(Effect.scoped)
    );
  }
);
