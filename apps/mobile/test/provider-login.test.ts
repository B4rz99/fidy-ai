import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { BackupRecoveryCode } from "@fidy/server/client";
import { Deferred, Effect, Fiber, Layer, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Continue, Logout, RecoveryCodeSaved, State, runCommand } from "@/commands/catalog";
import {
  AcceptConsent,
  AppleSignIn,
  Cancelled,
  ChooseIntent,
  CopyRecoveryCode,
  DisclosureFailed,
  OpenPrivacyPolicy,
  OpenRecovery,
  ProviderSheet,
  RecoveryCode,
  Refused,
  RetryDisclosure,
  SessionEnded,
  Uncertain,
  Waiting,
  choosingLogin,
} from "@/features/authentication/contract";
import { AuthenticationModel, recoveryCodeAtom } from "@/features/authentication/model";
import { signedOut } from "@/session/contract";
import { WebSessionOwner } from "@/session/owner";
import { nativeHttpClient } from "@/runtime";
import { localApp, storedBearer } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import {
  invalid,
  lostAnswer,
  noAnswer,
  pairingProxy,
  redeemPath,
  unavailable,
  undecodable,
} from "./pairing-proxy";

const Projection = Schema.fromJsonString(Schema.Unknown);

const app = Effect.gen(function* () {
  const server = yield* localServer;

  return { server, inApp: yield* localApp(server) };
});

const proxiedApp = Effect.gen(function* () {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);

  return { proxy, inApp: yield* localApp({ api: proxy.api, fixtures: server.fixtures }) };
});

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("provider login against the local server", (it) => {
  it.effect("signup records Consent, shows the recovery code once and signs in", () =>
    Effect.gen(function* () {
      const { inApp } = yield* app;

      const signup = yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));

      expect(signup.authentication).toMatchObject({
        intent: "signup",
        disclosure: { accepted: false },
      });

      const unaccepted = yield* inApp(
        runCommand(Continue.make({ provider: "google", as: "carol" }))
      );

      expect(unaccepted.session).toEqual(signedOut);
      expect(unaccepted.authentication).toMatchObject({
        intent: "signup",
        disclosure: { accepted: false },
      });

      yield* inApp(runCommand(AcceptConsent.make({ accepted: true })));

      const created = yield* inApp(runCommand(Continue.make({ provider: "google", as: "carol" })));

      const code = yield* AuthenticationModel.pipe(
        Effect.service,
        Effect.flatMap((model) => model.recoveryCode),
        inApp,
        Effect.map(Option.getOrThrow)
      );

      expect(created.session._tag).toBe("SignedIn");
      expect(created.authentication).toEqual(RecoveryCode.make({ copy: "Idle" }));

      const copied = yield* inApp(runCommand(CopyRecoveryCode.make({})));

      expect(copied.authentication).toEqual(RecoveryCode.make({ copy: "Copied" }));
      expect(Schema.is(BackupRecoveryCode)(Redacted.value(code))).toBe(true);

      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);
      const projected = yield* Schema.encodeEffect(Projection)(created);

      expect(projected).not.toContain(bearer);
      expect(projected).not.toContain(Redacted.value(code));

      const saved = yield* inApp(runCommand(RecoveryCodeSaved.make({})));
      const registry = yield* inApp(WebSessionOwner.use((owner) => owner.registry));

      expect(saved.authentication).toEqual(choosingLogin);
      expect(saved.session._tag).toBe("SignedIn");
      expect(Option.isNone(registry.get(recoveryCodeAtom))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("a disclosure that failed to load is retried and its privacy policy opens", () =>
    Effect.gen(function* () {
      const { inApp, proxy } = yield* proxiedApp;

      proxy.answerNext("/web/providers/disclosure", unavailable);

      const failed = yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));

      expect(failed.authentication).toMatchObject({ disclosure: DisclosureFailed.make({}) });

      const unopened = yield* inApp(runCommand(OpenPrivacyPolicy.make({})));

      expect(Option.isNone(unopened.openedPage)).toBe(true);

      const retried = yield* inApp(runCommand(RetryDisclosure.make({})));

      expect(retried.authentication).toMatchObject({ disclosure: { accepted: false } });

      const opened = yield* inApp(runCommand(OpenPrivacyPolicy.make({})));

      expect(retried.authentication).toMatchObject({
        disclosure: { disclosure: { policyUrl: Option.getOrThrow(opened.openedPage) } },
      });
    }).pipe(Effect.scoped)
  );

  it.effect("recovering an account opens the web and stays at login", () =>
    Effect.gen(function* () {
      const { inApp } = yield* app;
      const opened = yield* inApp(runCommand(OpenRecovery.make({})));

      expect(opened.openedPage).toEqual(Option.some("https://app.fidyapp.com/login"));
      expect(opened.authentication).toEqual(choosingLogin);
    }).pipe(Effect.scoped)
  );

  it.effect("login signs a linked User in with Microsoft and logout ends it", () =>
    Effect.gen(function* () {
      const { server, inApp } = yield* app;

      const signedIn = yield* inApp(
        runCommand(Continue.make({ provider: "microsoft", as: "alice" }))
      );

      expect(signedIn.session).toMatchObject({ user: { id: server.users.alice } });
      expect(signedIn.authentication).toEqual(choosingLogin);

      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);
      const loggedOut = yield* inApp(runCommand(Logout.make({})));
      const client = yield* HttpClient.HttpClient;

      const user = yield* client.execute(
        HttpClientRequest.get(new URL("/user", server.api)).pipe(
          HttpClientRequest.bearerToken(bearer)
        )
      );

      expect(loggedOut.session).toEqual(signedOut);
      expect(loggedOut.authentication).toEqual(choosingLogin);
      expect(user.status).toBe(401);
    }).pipe(Effect.scoped)
  );

  it.effect("an unknown account, a refusal and a dismissed sheet stay signed out", () =>
    Effect.gen(function* () {
      const { inApp } = yield* app;

      const unknown = yield* inApp(runCommand(Continue.make({ provider: "google", as: "dave" })));

      expect(unknown.session).toEqual(signedOut);
      expect(unknown.authentication).toMatchObject({ notice: Refused.make({}) });

      const denied = yield* inApp(runCommand(Continue.make({ provider: "google", as: "deny" })));

      expect(denied.authentication).toMatchObject({ notice: Refused.make({}) });

      const dismissed = yield* inApp(
        runCommand(Continue.make({ provider: "microsoft", as: "dismiss" }))
      );

      expect(dismissed.session).toEqual(signedOut);
      expect(dismissed.authentication).toMatchObject({ notice: Cancelled.make({}) });
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "Apple signup binds the Apple subject and a later Apple login reaches the same User",
    () =>
      Effect.gen(function* () {
        const { inApp } = yield* app;

        yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));
        yield* inApp(runCommand(AcceptConsent.make({ accepted: true })));

        const created = yield* inApp(
          runCommand(Continue.make({ provider: "apple", as: "apple-erin" }))
        );

        expect(created.session._tag).toBe("SignedIn");
        expect(created.authentication).toEqual(RecoveryCode.make({ copy: "Idle" }));

        yield* inApp(runCommand(RecoveryCodeSaved.make({})));
        yield* inApp(runCommand(Logout.make({})));

        const again = yield* inApp(
          runCommand(Continue.make({ provider: "apple", as: "apple-erin" }))
        );

        expect(again.session).toMatchObject({
          user: {
            id: Predicate.isTagged(created.session, "SignedIn") && created.session.user.id,
          },
        });
        expect(again.authentication).toEqual(choosingLogin);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "an unknown Apple account, an Apple refusal and a dismissed Apple sheet stay signed out",
    () =>
      Effect.gen(function* () {
        const { inApp } = yield* app;

        const unknown = yield* inApp(
          runCommand(Continue.make({ provider: "apple", as: "apple-dave" }))
        );

        expect(unknown.session).toEqual(signedOut);
        expect(unknown.authentication).toMatchObject({ notice: Refused.make({}) });

        const denied = yield* inApp(runCommand(Continue.make({ provider: "apple", as: "deny" })));

        expect(denied.authentication).toMatchObject({ notice: Refused.make({}) });

        const dismissed = yield* inApp(
          runCommand(Continue.make({ provider: "apple", as: "dismiss" }))
        );

        expect(dismissed.authentication).toMatchObject({ notice: Cancelled.make({}) });
        expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
      }).pipe(Effect.scoped)
  );

  it.effect("cancelling while the sheet is open dismisses it and stays signed out", () =>
    Effect.gen(function* () {
      const { inApp } = yield* app;
      const opened = yield* Deferred.make<void>();
      const dismissed = yield* Deferred.make<void>();

      const sheet = ProviderSheet.of({
        open: () =>
          Deferred.succeed(opened, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(dismissed, undefined))
          ),
      });

      const model = yield* inApp(Effect.service(AuthenticationModel));
      const apple = AppleSignIn.of({ signIn: () => Effect.die("Apple is not offered") });
      const attempt = yield* Effect.forkChild(model.continueWith("google", { sheet, apple }));

      yield* Deferred.await(opened);

      const waiting = yield* model.state;

      expect(Predicate.isTagged(waiting, "Waiting") && waiting.provider).toBe("google");

      yield* model.cancel;
      yield* Fiber.await(attempt);
      yield* Deferred.await(dismissed);

      const cancelled = yield* model.state;

      expect(Predicate.isTagged(cancelled, "Choosing")).toBe(true);
      expect(cancelled).toMatchObject({ notice: Cancelled.make({}) });
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("a session the server ended returns to login with a notice", () =>
    Effect.gen(function* () {
      const { server, inApp } = yield* app;

      yield* inApp(runCommand(Continue.make({ provider: "google", as: "bob" })));

      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);
      const client = yield* HttpClient.HttpClient;

      yield* client.execute(
        HttpClientRequest.post(new URL("/app/session/logout", server.api)).pipe(
          HttpClientRequest.bearerToken(bearer)
        )
      );

      const ended = yield* inApp(runCommand(State.make({})));

      expect(ended.session).toEqual(signedOut);
      expect(ended.authentication).toMatchObject({ notice: SessionEnded.make({}) });

      const signup = yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));

      expect(signup.authentication).not.toHaveProperty("notice");
    }).pipe(Effect.scoped)
  );

  it.effect("a stored session the server ended does not block a new login", () =>
    Effect.gen(function* () {
      const { server, inApp } = yield* app;

      yield* inApp(runCommand(Continue.make({ provider: "google", as: "bob" })));

      const ended = Option.getOrThrow(yield* inApp(storedBearer));
      const client = yield* HttpClient.HttpClient;

      yield* client.execute(
        HttpClientRequest.post(new URL("/app/session/logout", server.api)).pipe(
          HttpClientRequest.bearerToken(Redacted.value(ended))
        )
      );

      const again = yield* inApp(runCommand(Continue.make({ provider: "google", as: "bob" })));
      const renewed = Option.getOrThrow(yield* inApp(storedBearer));

      expect(Predicate.isTagged(again.session, "SignedIn")).toBe(true);
      expect(Redacted.value(renewed)).not.toBe(Redacted.value(ended));
    }).pipe(Effect.scoped)
  );

  it.effect("a provider login whose redemption is refused fails without asking again", () =>
    Effect.gen(function* () {
      const { inApp, proxy } = yield* proxiedApp;

      proxy.answerNext(redeemPath, invalid);

      const failed = yield* inApp(runCommand(Continue.make({ provider: "google", as: "alice" })));

      expect(failed.session).toEqual(signedOut);
      expect(failed.authentication).toMatchObject({ notice: Refused.make({}) });
      expect(proxy.requests(redeemPath)).toBe(1);
    }).pipe(Effect.scoped)
  );

  it.effect("a signup whose completion answer is lost warns that the User may exist", () =>
    Effect.gen(function* () {
      const { inApp, proxy } = yield* proxiedApp;

      yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));
      yield* inApp(runCommand(AcceptConsent.make({ accepted: true })));
      proxy.answerNext("/app/providers/google/complete", lostAnswer);

      const uncertain = yield* inApp(runCommand(Continue.make({ provider: "google", as: "ines" })));

      expect(uncertain.session).toEqual(signedOut);
      expect(uncertain.authentication).toMatchObject({
        notice: Uncertain.make({ provider: "google" }),
      });
    }).pipe(Effect.scoped)
  );

  it.effect("a signup whose session answer cannot be read keeps its recovery code on screen", () =>
    Effect.gen(function* () {
      const { inApp, proxy } = yield* proxiedApp;

      yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));
      yield* inApp(runCommand(AcceptConsent.make({ accepted: true })));
      proxy.answerNext(redeemPath, undecodable);

      const created = yield* inApp(runCommand(Continue.make({ provider: "google", as: "frida" })));

      expect(created.session).toEqual(signedOut);
      expect(created.authentication).toEqual(RecoveryCode.make({ copy: "Idle" }));
      expect(proxy.requests(redeemPath)).toBe(1);
    }).pipe(Effect.scoped)
  );

  it.effect("a new login replaces a signup that is still asking for its session", () =>
    Effect.gen(function* () {
      const { inApp, proxy } = yield* proxiedApp;
      const model = yield* inApp(Effect.service(AuthenticationModel));

      yield* inApp(runCommand(ChooseIntent.make({ intent: "signup" })));
      yield* inApp(runCommand(AcceptConsent.make({ accepted: true })));

      const redeeming = yield* proxy.askedNext(redeemPath, noAnswer);

      const signup = yield* inApp(
        runCommand(Continue.make({ provider: "google", as: "gael" }))
      ).pipe(Effect.forkScoped);

      yield* redeeming.asked;

      expect(yield* model.state).toEqual(RecoveryCode.make({ copy: "Idle" }));

      yield* inApp(runCommand(RecoveryCodeSaved.make({})));

      const opened = yield* Deferred.make<void>();

      const sheet = ProviderSheet.of({
        open: () => Deferred.succeed(opened, undefined).pipe(Effect.andThen(Effect.never)),
      });

      const apple = AppleSignIn.of({ signIn: () => Effect.die("Apple is not offered") });
      const attempt = yield* Effect.forkChild(model.continueWith("google", { sheet, apple }));

      yield* Deferred.await(opened);
      yield* Fiber.join(signup);

      expect(yield* model.state).toEqual(Waiting.make({ provider: "google", intent: "login" }));

      yield* model.cancel;
      yield* Fiber.join(attempt);
    }).pipe(Effect.scoped)
  );
});
