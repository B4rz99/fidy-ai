import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { DateTime, Effect, Predicate, Schema } from "effect";
import { expect } from "vitest";
import type { Miniflare } from "miniflare";
import {
  type OAuthReviewChoice,
  oauthIssuer,
  oauthPaths,
  oauthResource,
} from "../../src/shell/oauth-agents/contract";
import { type PATScope } from "../../src/core/tokens/contract";
import { BackupRecoveryCode } from "../../src/core/recovery/contract";
import { ProviderBrowserProof } from "../../src/shell/provider-authentication/contract";
import { defaultOAuthConnectionLifetimeDays } from "../../src/core/oauth-agents/contract";
import { webSignupDisclosure } from "../../src/shell/consent/operations";
import { browser, loginOnlyBrowser } from "../browser-bootstrap.test-fixture";
import { native, nativeBrowserPlatform } from "../user-store.test-fixture";
import { publicClient, tokenPair } from "../native-grant.test-fixture";
import { alice, seed } from "../financial-user-store.test-fixture";

const weekMs = 604800000;

const reviewPath = (requestId: string): string => `${oauthPaths.review}?requestId=${requestId}`;

const text = (value: unknown): string => (Predicate.isString(value) ? value : "");

const requestIdOf = (location: unknown): string =>
  text(new URL(text(location)).pathname.split("/").at(-1));

const choiceOf = (
  requestId: string,
  reviewedAt: DateTime.DateTime,
  scopes: ReadonlyArray<PATScope>
): typeof OAuthReviewChoice.Encoded => ({
  requestId,
  scopes,
  lifetimeDays: 7,
  reviewedAt: DateTime.formatIso(reviewedAt),
  expiresAt: DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(reviewedAt) + weekMs)),
});

type Runtime = Miniflare;

const Completion = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["created", "disclosed"]),
    backupRecoveryCode: BackupRecoveryCode,
  }),
  Schema.Struct({ status: Schema.Literal("approved") }),
]);

const readCompletion = (
  response: Pick<Response, "json">
): Effect.Effect<typeof Completion.Type, Schema.SchemaError> =>
  Effect.flatMap(
    native(() => response.json()),
    Schema.decodeUnknownEffect(Completion)
  );

const drain = (response: Pick<Response, "arrayBuffer">): Effect.Effect<ArrayBuffer> =>
  native(() => response.arrayBuffer());

const supportAssertion = Effect.fnUntraced(function* (signer: Fetcher) {
  const response = yield* native(() => signer.fetch("https://fixture.invalid/support-assertion"));

  return yield* native(() => response.text());
});

const exchangeCode = Effect.fn(function* ({
  runtime,
  clientId,
  verifier,
  code,
}: Readonly<{
  runtime: Runtime;
  clientId: string;
  verifier: string;
  code: string;
}>) {
  return yield* native(() =>
    runtime.dispatchFetch(oauthIssuer + oauthPaths.token, {
      method: "POST",
      headers: {
        "cf-connecting-ip": "192.0.2.75",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        resource: oauthResource,
        code,
        grant_type: "authorization_code",
        redirect_uri: "https://client.example/callback",
        code_verifier: verifier,
      }).toString(),
    })
  );
});

const connectedResponse = Schema.Struct({
  connectionId: Schema.String,
  callback: Schema.String,
});

const authorizationCode = (callback: string): string =>
  new URL(callback).searchParams.get("code") ?? "";

const reviewProjection = Effect.fn(function* (runtime: Runtime, requestId: string) {
  const { headers } = browser(runtime);

  const anonymousReview = yield* native(() =>
    runtime.dispatchFetch(oauthIssuer + reviewPath(requestId), {
      headers: { ...headers, origin: "https://app.fidyapp.com" },
    })
  );

  expect(anonymousReview.status).toBe(200);

  return yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      reviewedAt: Schema.DateTimeUtcFromString,
      consentRevision: Schema.String,
    })
  )(yield* native(() => anonymousReview.json()));
});

const verifiedProvider = Effect.fn(function* (
  runtime: Runtime,
  subject: string,
  requestId: string
) {
  const { api, headers, post } = browser(runtime);
  const proof = yield* browser(runtime).pair;

  const started = yield* post("/web/providers/google/start", {
    ...proof,
    intent: "oauth",
    consentRevision: webSignupDisclosure().revision,
    requestId,
  });

  expect(started.status).toBe(200);
  const cookie = text(started.headers.get("set-cookie")?.split(";")[0]);

  const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ authorizationUrl: Schema.String })
  )(yield* native(() => started.json()));

  const authorization = new URL(authorizationUrl);
  const callback = new URL("/providers/google/callback", api);
  callback.search = new URLSearchParams({
    state: text(authorization.searchParams.get("state")),
    code: text(authorization.searchParams.get("nonce")) + "." + subject + ".valid",
  }).toString();

  const returned = yield* native(() =>
    runtime.dispatchFetch(callback.href, {
      headers: { ...headers, cookie },
      redirect: "manual",
    })
  );

  expect(returned.status).toBe(303);
  yield* native(() => returned.arrayBuffer());

  const verified = yield* post("/web/providers/google/status", proof);
  expect(yield* native(() => verified.json())).toEqual({ status: "verified" });

  return { post, proof };
});

const connectProvider = (
  post: ReturnType<typeof browser>["post"],
  proof: Readonly<{ pairingId: string; privateVerifier: string }>,
  choice: typeof OAuthReviewChoice.Encoded
): ReturnType<ReturnType<typeof browser>["post"]> =>
  post("/web/oauth/connect", {
    choice,
    provider: {
      provider: "google",
      pairingId: proof.pairingId,
      privateVerifier: proof.privateVerifier,
    },
  });

const verifiedReviewSignup = Effect.fn(function* (
  runtime: Runtime,
  scopes: ReadonlyArray<string>,
  subject: string
) {
  const client = yield* publicClient(runtime, scopes);
  const requestId = requestIdOf(client.start.headers.get("location"));
  const projected = yield* reviewProjection(runtime, requestId);
  const provider = yield* verifiedProvider(runtime, subject, requestId);

  return {
    ...provider,
    requestId,
    projected,
    clientId: client.client_id,
    verifier: client.verifier,
  };
});

const directoryStore = Effect.fn(function* (runtime: Runtime) {
  return yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );
});

const signupCounts = Effect.fn(function* (runtime: Runtime) {
  const directory = yield* directoryStore(runtime);

  const routes = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ user_id: Schema.String, established: Schema.Int }))
  )(yield* native(() => directory.exec("SELECT user_id,established FROM provider_routes")));

  const stores = yield* Effect.forEach(routes, (route) =>
    Effect.gen(function* () {
      const store = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
      );

      const [counts] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ users: Schema.Int, connections: Schema.Int }))
      )(
        yield* native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM oauth_connections) AS connections"
          )
        )
      );

      return counts ?? { users: 0, connections: 0 };
    })
  );

  return {
    routes,
    users: stores.reduce((total, row) => total + row.users, 0),
    connections: stores.reduce((total, row) => total + row.connections, 0),
  };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "signs up inside the OAuth review, records both decisions, and returns the client callback",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const { api, headers, post } = browser(runtime);
        const { start } = yield* publicClient(runtime, ["read", "write"]);

        const requestId = requestIdOf(start.headers.get("location"));

        const anonymousReview = yield* native(() =>
          runtime.dispatchFetch(oauthIssuer + reviewPath(requestId), {
            headers: { ...headers, origin: "https://app.fidyapp.com" },
          })
        );

        expect(anonymousReview.status).toBe(200);

        const projected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            visitor: Schema.Literals(["unknown", "signed-in-user"]),
            reviewedAt: Schema.DateTimeUtcFromString,
            defaultLifetimeDays: Schema.Int,
            consentRevision: Schema.String,
          })
        )(yield* native(() => anonymousReview.json()));

        expect(projected.visitor).toBe("unknown");
        expect(projected.defaultLifetimeDays).toBe(defaultOAuthConnectionLifetimeDays);
        expect(projected.consentRevision).toBe(webSignupDisclosure().revision);

        const begun = yield* browser(runtime).pair;

        const started = yield* post("/web/providers/google/start", {
          ...begun,
          intent: "oauth",
          consentRevision: projected.consentRevision,
          requestId,
        });

        expect(started.status).toBe(200);
        const cookie = text(started.headers.get("set-cookie")?.split(";")[0]);

        const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ authorizationUrl: Schema.String })
        )(yield* native(() => started.json()));

        const authorization = new URL(authorizationUrl);
        const state = text(authorization.searchParams.get("state"));
        const nonce = text(authorization.searchParams.get("nonce"));
        const callback = new URL("/providers/google/callback", api);
        callback.search = new URLSearchParams({
          state,
          code: nonce + ".oauth-signup.valid",
        }).toString();

        const returned = yield* native(() =>
          runtime.dispatchFetch(callback.href, {
            headers: { ...headers, cookie },
            redirect: "manual",
          })
        );

        expect(returned.status).toBe(303);
        yield* native(() => returned.arrayBuffer());
        const verified = yield* post("/web/providers/google/status", begun);
        expect(yield* native(() => verified.json())).toEqual({ status: "verified" });

        const choice = choiceOf(requestId, projected.reviewedAt, ["read", "write"]);

        const completed = yield* connectProvider(post, begun, choice);

        expect(completed.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(connectedResponse)(
          yield* native(() => completed.json())
        );

        expect(new URL(connected.callback).searchParams.get("code")).not.toBe("");

        const directory = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        const [route] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ user_id: Schema.String, established: Schema.Int }))
        )(yield* native(() => directory.exec("SELECT user_id,established FROM provider_routes")));

        expect(route?.established).toBe(1);

        if (route === undefined) return yield* Effect.die("Missing provider route");

        const store = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
        );

        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM provider_credentials) AS credentials,(SELECT count(*) FROM backup_recovery_credentials) AS recovery,(SELECT count(*) FROM oauth_connections) AS connections,(SELECT count(*) FROM consent_history WHERE record_type='processing_grant') AS processing,(SELECT count(*) FROM consent_history WHERE record_type='oauth_grant' AND connection_id=?) AS oauth",
              connected.connectionId
            )
          )
        ).toEqual([
          { users: 1, credentials: 1, recovery: 0, connections: 1, processing: 1, oauth: 1 },
        ]);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT json_extract(disclosure_json,'$.revision') AS revision FROM consent_history WHERE record_type='processing_grant'"
            )
          )
        ).toEqual([{ revision: projected.consentRevision }]);
        expect(
          yield* native(() =>
            store.exec("SELECT state FROM oauth_review_requests WHERE id=?", requestId)
          )
        ).toEqual([{ state: "connected" }]);
      })
  );

  test.effect(
    "returns the client callback again when the committed OAuth completion is retried",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const { api, headers, post } = browser(runtime);
        const { start, client_id, verifier } = yield* publicClient(runtime, ["read", "write"]);

        const requestId = requestIdOf(start.headers.get("location"));

        const anonymousReview = yield* native(() =>
          runtime.dispatchFetch(oauthIssuer + reviewPath(requestId), {
            headers: { ...headers, origin: "https://app.fidyapp.com" },
          })
        );

        const projected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            reviewedAt: Schema.DateTimeUtcFromString,
            consentRevision: Schema.String,
          })
        )(yield* native(() => anonymousReview.json()));

        const begun = yield* browser(runtime).pair;

        const started = yield* post("/web/providers/google/start", {
          ...begun,
          intent: "oauth",
          consentRevision: projected.consentRevision,
          requestId,
        });

        const cookie = text(started.headers.get("set-cookie")?.split(";")[0]);

        const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ authorizationUrl: Schema.String })
        )(yield* native(() => started.json()));

        const authorization = new URL(authorizationUrl);
        const callback = new URL("/providers/google/callback", api);
        callback.search = new URLSearchParams({
          state: text(authorization.searchParams.get("state")),
          code: text(authorization.searchParams.get("nonce")) + ".oauth-retry.valid",
        }).toString();

        const returned = yield* native(() =>
          runtime.dispatchFetch(callback.href, {
            headers: { ...headers, cookie },
            redirect: "manual",
          })
        );

        expect(returned.status).toBe(303);
        yield* native(() => returned.arrayBuffer());

        const verified = yield* post("/web/providers/google/status", begun);
        expect(yield* native(() => verified.json())).toEqual({ status: "verified" });

        const choice = choiceOf(requestId, projected.reviewedAt, ["read", "write"]);

        const completed = yield* connectProvider(post, begun, choice);
        expect(completed.status).toBe(200);

        const firstConnected = yield* Schema.decodeUnknownEffect(connectedResponse)(
          yield* native(() => completed.json())
        );

        const firstCode = authorizationCode(firstConnected.callback);
        expect(firstCode).not.toBe("");

        const retried = yield* connectProvider(post, begun, choice);
        expect(retried.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(connectedResponse)(
          yield* native(() => retried.json())
        );

        const retriedCode = authorizationCode(connected.callback);

        expect(retriedCode).not.toBe("");
        expect(retriedCode).not.toBe(firstCode);
        expect(connected.connectionId).toBe(firstConnected.connectionId);

        const firstExchange = yield* exchangeCode({
          runtime,
          clientId: client_id,
          verifier,
          code: firstCode,
        });

        expect(firstExchange.status).toBe(400);
        yield* drain(firstExchange);

        const issued = yield* exchangeCode({
          runtime,
          clientId: client_id,
          verifier,
          code: retriedCode,
        });

        expect(issued.status).toBe(200);

        const credential = yield* Schema.decodeUnknownEffect(tokenPair)(
          yield* native(() => issued.json())
        );

        expect(credential.access_token).not.toBe("");

        const directory = yield* directoryStore(runtime);

        const routes = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ count: Schema.Int }))
        )(
          yield* native(() =>
            directory.exec(
              "SELECT count(*) AS count FROM oauth_routes WHERE kind='code' AND operation=?",
              requestId
            )
          )
        );

        expect(routes).toEqual([{ count: 1 }]);

        const wrongVerifier = yield* connectProvider(
          post,
          { ...begun, privateVerifier: "A" + begun.privateVerifier.slice(1) },
          choice
        );

        expect(wrongVerifier.status).toBe(400);
        yield* native(() => wrongVerifier.arrayBuffer());
      })
  );

  test.effect(
    "connects the existing User for a provider subject without a second User or TrialPeriod",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const existing = yield* seed(runtime, alice, false);
        const issuer = "https://accounts.google.com";
        const subject = "oauth-existing";

        yield* existing.exec(
          "UPDATE users SET trial_started_at_ms=created_at_ms,trial_ends_at_ms=created_at_ms+604800000,lifetime_registered=1"
        );
        yield* existing.exec(
          "INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) VALUES (?,?,?,?,?)",
          issuer,
          subject,
          alice.user,
          "shared@example.test",
          existing.now
        );
        yield* native(() =>
          existing.directory.exec(
            "INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt,established) VALUES (?,?,?,?,1)",
            issuer,
            subject,
            alice.user,
            "preexisting"
          )
        );
        yield* existing.exec(
          "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES(?,?,'processing_grant',?)",
          "consent-existing-" + alice.session,
          alice.user,
          existing.now
        );

        const { api, headers, post } = browser(runtime);
        const { start } = yield* publicClient(runtime, ["read"]);

        const requestId = requestIdOf(start.headers.get("location"));

        const anonymousReview = yield* native(() =>
          runtime.dispatchFetch(oauthIssuer + reviewPath(requestId), {
            headers: { ...headers, origin: "https://app.fidyapp.com" },
          })
        );

        expect(anonymousReview.status).toBe(200);

        const projected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            reviewedAt: Schema.DateTimeUtcFromString,
            consentRevision: Schema.String,
          })
        )(yield* native(() => anonymousReview.json()));

        const proof = yield* browser(runtime).pair;

        const started = yield* post("/web/providers/google/start", {
          ...proof,
          intent: "oauth",
          consentRevision: projected.consentRevision,
          requestId,
        });

        expect(started.status).toBe(200);
        const cookie = text(started.headers.get("set-cookie")?.split(";")[0]);

        const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ authorizationUrl: Schema.String })
        )(yield* native(() => started.json()));

        const authorization = new URL(authorizationUrl);
        const state = text(authorization.searchParams.get("state"));
        const nonce = text(authorization.searchParams.get("nonce"));
        const callback = new URL("/providers/google/callback", api);
        callback.search = new URLSearchParams({
          state,
          code: nonce + "." + subject + ".valid",
        }).toString();

        const returned = yield* native(() =>
          runtime.dispatchFetch(callback.href, {
            headers: { ...headers, cookie },
            redirect: "manual",
          })
        );

        expect(returned.status).toBe(303);
        yield* native(() => returned.arrayBuffer());
        const verified = yield* post("/web/providers/google/status", proof);
        expect(yield* native(() => verified.json())).toEqual({ status: "verified" });
        const choice = choiceOf(requestId, projected.reviewedAt, ["read"]);

        const completed = yield* connectProvider(post, proof, choice);

        expect(completed.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(connectedResponse)(
          yield* native(() => completed.json())
        );

        expect(new URL(connected.callback).searchParams.get("code")).not.toBe("");
        expect(
          yield* native(() =>
            existing.directory.exec(
              "SELECT user_id,established FROM provider_routes WHERE issuer=? AND subject=?",
              issuer,
              subject
            )
          )
        ).toEqual([{ user_id: alice.user, established: 1 }]);
        expect(
          yield* native(() =>
            existing.local.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM users WHERE trial_started_at_ms IS NOT NULL) AS trials,(SELECT count(*) FROM oauth_connections) AS connections,(SELECT count(*) FROM consent_history WHERE record_type='processing_grant') AS processing"
            )
          )
        ).toEqual([{ users: 1, trials: 1, connections: 1, processing: 1 }]);
      })
  );

  test.effect("a rejected provider sign-in creates no User and leaves the request reviewable", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      const { api, headers, post } = browser(runtime);
      const { start } = yield* publicClient(runtime, ["read"]);

      const requestId = requestIdOf(start.headers.get("location"));

      const proof = yield* browser(runtime).pair;

      const started = yield* post("/web/providers/google/start", {
        ...proof,
        intent: "oauth",
        consentRevision: webSignupDisclosure().revision,
        requestId,
      });

      expect(started.status).toBe(200);
      const cookie = text(started.headers.get("set-cookie")?.split(";")[0]);

      const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ authorizationUrl: Schema.String })
      )(yield* native(() => started.json()));

      const authorization = new URL(authorizationUrl);
      const state = text(authorization.searchParams.get("state"));
      const nonce = text(authorization.searchParams.get("nonce"));
      const callback = new URL("/providers/google/callback", api);
      callback.search = new URLSearchParams({
        state,
        code: nonce + ".oauth-signup.deny",
      }).toString();

      const returned = yield* native(() =>
        runtime.dispatchFetch(callback.href, {
          headers: { ...headers, cookie },
          redirect: "manual",
        })
      );

      expect(returned.status).toBe(303);
      yield* native(() => returned.arrayBuffer());
      const rejected = yield* post("/web/providers/google/status", proof);
      expect(yield* native(() => rejected.json())).toEqual({
        status: "rejected",
      });
      const projected = yield* reviewProjection(runtime, requestId);

      const completed = yield* connectProvider(
        post,
        proof,
        choiceOf(requestId, projected.reviewedAt, ["read"])
      );

      expect(completed.status).toBe(400);
      yield* native(() => completed.arrayBuffer());

      const directory = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
      );

      expect(
        yield* native(() => directory.exec("SELECT count(*) AS n FROM provider_routes"))
      ).toEqual([{ n: 0 }]);

      const review = yield* native(() =>
        runtime.dispatchFetch(oauthIssuer + reviewPath(requestId), {
          headers: { ...headers, origin: "https://app.fidyapp.com" },
        })
      );

      expect(review.status).toBe(200);
      yield* native(() => review.arrayBuffer());
    })
  );

  test.effect("refuses a choice that grants scopes outside the requested set", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();

      const { post, proof, requestId, projected } = yield* verifiedReviewSignup(
        runtime,
        ["read"],
        "oauth-scope-widening"
      );

      const completed = yield* connectProvider(
        post,
        proof,
        choiceOf(requestId, projected.reviewedAt, ["read", "write"])
      );

      expect(completed.status).toBe(400);
      yield* native(() => completed.arrayBuffer());

      const counts = yield* signupCounts(runtime);
      expect(counts.users).toBe(0);
      expect(counts.connections).toBe(0);
      expect(counts.routes.every((route) => route.established === 0)).toBe(true);
    })
  );

  test.effect("refuses a forged expiration and an out-of-range lifetime", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();

      const forged = yield* verifiedReviewSignup(runtime, ["read"], "oauth-forged-expiry");
      const forgedChoice = choiceOf(forged.requestId, forged.projected.reviewedAt, ["read"]);

      const shifted = DateTime.makeUnsafe(
        DateTime.toEpochMillis(forged.projected.reviewedAt) + weekMs + 86_400_000
      );

      const forgedCompletion = yield* connectProvider(forged.post, forged.proof, {
        ...forgedChoice,
        expiresAt: DateTime.formatIso(shifted),
      });

      expect(forgedCompletion.status).toBe(400);
      yield* native(() => forgedCompletion.arrayBuffer());

      const outOfRange = yield* verifiedReviewSignup(runtime, ["read"], "oauth-forged-lifetime");

      const lifetimeCompletion = yield* connectProvider(
        outOfRange.post,
        outOfRange.proof,
        Object.assign(choiceOf(outOfRange.requestId, outOfRange.projected.reviewedAt, ["read"]), {
          lifetimeDays: 8,
        })
      );

      expect(lifetimeCompletion.status).toBe(400);
      yield* native(() => lifetimeCompletion.arrayBuffer());

      const counts = yield* signupCounts(runtime);
      expect(counts.users).toBe(0);
      expect(counts.connections).toBe(0);
    })
  );

  test.effect(
    "settles distinct provider accounts racing one review into exactly one completion",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const { start } = yield* publicClient(runtime, ["read", "write"]);
        const requestId = requestIdOf(start.headers.get("location"));
        const projected = yield* reviewProjection(runtime, requestId);
        const first = yield* verifiedProvider(runtime, "oauth-race-first", requestId);
        const second = yield* verifiedProvider(runtime, "oauth-race-second", requestId);
        const review = choiceOf(requestId, projected.reviewedAt, ["read", "write"]);

        const directory = yield* directoryStore(runtime);
        yield* native(() =>
          directory.exec(
            "CREATE TRIGGER review_completion_unavailable BEFORE UPDATE ON oauth_review_requests WHEN NEW.code_generation<>OLD.code_generation BEGIN SELECT RAISE(ABORT,'unavailable'); END"
          )
        );

        const failed = yield* connectProvider(first.post, first.proof, review);

        expect(failed.status).not.toBe(200);
        yield* drain(failed);

        yield* native(() => directory.exec("DROP TRIGGER review_completion_unavailable"));

        const refused = yield* connectProvider(second.post, second.proof, review);

        expect(refused.status).toBe(400);
        yield* drain(refused);

        const retried = yield* connectProvider(first.post, first.proof, review);

        expect(retried.status).toBe(200);
        yield* drain(retried);

        const counts = yield* signupCounts(runtime);
        expect(counts.users).toBe(1);
        expect(counts.connections).toBe(1);
        expect(
          counts.routes.map((route) => route.established).sort((left, right) => left - right)
        ).toEqual([0, 1]);
      })
  );

  test.effect(
    "settles concurrent completions of the same attempt into exactly one User and one OAuthConnection",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();

        const { post, proof, requestId, projected } = yield* verifiedReviewSignup(
          runtime,
          ["read", "write"],
          "oauth-concurrent"
        );

        const choice = choiceOf(requestId, projected.reviewedAt, ["read", "write"]);

        const responses = yield* Effect.all(
          [connectProvider(post, proof, choice), connectProvider(post, proof, choice)],
          { concurrency: 2 }
        );

        yield* Effect.forEach(responses, drain, { discard: true });

        expect(responses.some((response) => response.status === 200)).toBe(true);

        const counts = yield* signupCounts(runtime);
        expect(counts.users).toBe(1);
        expect(counts.connections).toBe(1);
      })
  );

  test.effect("refuses a retry that names a different pending review", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();

      const { post, proof, requestId, projected } = yield* verifiedReviewSignup(
        runtime,
        ["read", "write"],
        "oauth-review-swap"
      );

      const completed = yield* connectProvider(
        post,
        proof,
        choiceOf(requestId, projected.reviewedAt, ["read", "write"])
      );

      expect(completed.status).toBe(200);
      yield* native(() => completed.arrayBuffer());

      const other = yield* publicClient(runtime, ["read", "write"]);
      const otherRequestId = requestIdOf(other.start.headers.get("location"));

      const swapped = yield* connectProvider(
        post,
        proof,
        choiceOf(otherRequestId, projected.reviewedAt, ["read", "write"])
      );

      expect(swapped.status).toBe(400);
      yield* native(() => swapped.arrayBuffer());

      const counts = yield* signupCounts(runtime);
      expect(counts.users).toBe(1);
      expect(counts.connections).toBe(1);
    })
  );

  test.effect(
    "completes the retry with the client callback when Directory fencing fails after the User Store commit",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();

        const { post, proof, requestId, projected, clientId, verifier } =
          yield* verifiedReviewSignup(runtime, ["read", "write"], "oauth-fencing");

        const directory = yield* directoryStore(runtime);
        yield* native(() =>
          directory.exec(
            "CREATE TRIGGER fencing_unavailable BEFORE UPDATE ON oauth_review_requests WHEN NEW.code_generation<>OLD.code_generation BEGIN SELECT RAISE(ABORT,'unavailable'); END"
          )
        );

        const choice = choiceOf(requestId, projected.reviewedAt, ["read", "write"]);

        const failed = yield* connectProvider(post, proof, choice);
        expect(failed.status).not.toBe(200);
        yield* native(() => failed.arrayBuffer());

        yield* native(() => directory.exec("DROP TRIGGER fencing_unavailable"));

        const retried = yield* connectProvider(post, proof, choice);
        expect(retried.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(connectedResponse)(
          yield* native(() => retried.json())
        );

        const retriedCode = authorizationCode(connected.callback);

        expect(retriedCode).not.toBe("");

        const issued = yield* exchangeCode({ runtime, clientId, verifier, code: retriedCode });
        expect(issued.status).toBe(200);

        const credential = yield* Schema.decodeUnknownEffect(tokenPair)(
          yield* native(() => issued.json())
        );

        expect(credential.access_token).not.toBe("");

        const routes = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ count: Schema.Int }))
        )(
          yield* native(() =>
            directory.exec(
              "SELECT count(*) AS count FROM oauth_routes WHERE kind='code' AND operation=?",
              requestId
            )
          )
        );

        expect(routes).toEqual([{ count: 1 }]);

        const counts = yield* signupCounts(runtime);
        expect(counts.users).toBe(1);
        expect(counts.connections).toBe(1);
        expect(counts.routes).toEqual([{ user_id: counts.routes[0]?.user_id, established: 1 }]);
      })
  );

  test.effect(
    "refuses an existing User whose processing Consent is withdrawn with consent_withdrawn",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const existing = yield* seed(runtime, alice, false);
        const issuer = "https://accounts.google.com";
        const subject = "oauth-withdrawn";

        yield* existing.exec(
          "UPDATE users SET trial_started_at_ms=created_at_ms,trial_ends_at_ms=created_at_ms+604800000,lifetime_registered=1"
        );
        yield* existing.exec(
          "INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) VALUES (?,?,?,?,?)",
          issuer,
          subject,
          alice.user,
          "shared@example.test",
          existing.now
        );
        yield* native(() =>
          existing.directory.exec(
            "INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt,established) VALUES (?,?,?,?,1)",
            issuer,
            subject,
            alice.user,
            "preexisting"
          )
        );
        yield* existing.exec(
          "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES(?,?,'processing_grant',?)",
          "consent-withdrawn-grant-" + alice.session,
          alice.user,
          existing.now
        );
        yield* existing.exec(
          "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES(?,?,'processing_withdrawal',?)",
          "consent-withdrawn-out-" + alice.session,
          alice.user,
          existing.now + 1
        );

        const { start } = yield* publicClient(runtime, ["read"]);
        const requestId = requestIdOf(start.headers.get("location"));
        const projected = yield* reviewProjection(runtime, requestId);
        const provider = yield* verifiedProvider(runtime, subject, requestId);

        const completed = yield* connectProvider(
          provider.post,
          provider.proof,
          choiceOf(requestId, projected.reviewedAt, ["read"])
        );

        expect(completed.status).toBe(400);

        const refusal = yield* Schema.decodeUnknownEffect(Schema.Struct({ error: Schema.String }))(
          yield* native(() => completed.json())
        );

        expect(refusal.error).toBe("consent_withdrawn");

        const counts = yield* signupCounts(runtime);
        expect(counts.connections).toBe(0);
        expect(
          yield* native(() =>
            existing.local.exec(
              "SELECT count(*) AS n FROM consent_history WHERE record_type='oauth_grant'"
            )
          )
        ).toEqual([{ n: 0 }]);
      })
  );

  test.effect(
    "discloses exactly one working BackupRecoveryCode across overlapping first web sign-ins",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const subject = "oauth-first-web";
        const signup = yield* verifiedReviewSignup(runtime, ["read"], subject);

        const connected = yield* connectProvider(
          signup.post,
          signup.proof,
          choiceOf(signup.requestId, signup.projected.reviewedAt, ["read"])
        );

        expect(connected.status).toBe(200);
        yield* drain(connected);

        const login = loginOnlyBrowser(runtime);
        const first = yield* login.login(subject, { provider: "google", scenario: "valid" });
        const second = yield* login.login(subject, { provider: "google", scenario: "valid" });
        const firstCompleted = yield* login.post("/web/providers/google/complete", first.proof);
        const secondCompleted = yield* login.post("/web/providers/google/complete", second.proof);

        expect(firstCompleted.status).toBe(200);
        expect(secondCompleted.status).toBe(200);

        const firstCompletion = yield* readCompletion(firstCompleted);
        const secondCompletion = yield* readCompletion(secondCompleted);
        const completions = [firstCompletion, secondCompletion];

        const codes = completions.flatMap((completion) =>
          "backupRecoveryCode" in completion ? [completion.backupRecoveryCode] : []
        );

        expect(codes).toHaveLength(1);
        const [backupRecoveryCode] = codes;

        if (backupRecoveryCode === undefined) return yield* Effect.die("Missing disclosure");

        const pairing = yield* login.post("/web/pairings", {});

        const recovery = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ ...ProviderBrowserProof.fields, publicCode: Schema.String })
        )(yield* native(() => pairing.json()));

        const { FIXTURE_PROVIDER: signer } = yield* native(() =>
          runtime.getBindings<{ FIXTURE_PROVIDER: Fetcher }>("core")
        );

        const assertion = yield* supportAssertion(signer);

        const approved = yield* native(() =>
          runtime.dispatchFetch(login.api + "/internal/support-recovery", {
            method: "POST",
            headers: {
              "cf-access-jwt-assertion": assertion,
              connection: "close",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              pairingCode: recovery.publicCode,
              backupRecoveryCode,
            }),
          })
        );

        expect(approved.status).toBe(200);
        yield* drain(approved);

        const later = yield* login.login(subject, { provider: "google", scenario: "valid" });
        const repeated = yield* login.post("/web/providers/google/complete", later.proof);

        expect(repeated.status).toBe(200);
        expect(yield* native(() => repeated.json())).toEqual({ status: "approved" });
      })
  );

  test.effect(
    "the provider completion endpoint refuses an OAuth-intent handoff outside connect",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const { post } = browser(runtime);
        const { start } = yield* publicClient(runtime, ["read"]);
        const requestId = requestIdOf(start.headers.get("location"));
        const provider = yield* verifiedProvider(runtime, "oauth-complete-refused", requestId);

        const completed = yield* post("/web/providers/google/complete", provider.proof);

        expect(completed.status).toBe(400);
        yield* native(() => completed.arrayBuffer());

        const counts = yield* signupCounts(runtime);
        expect(counts.users).toBe(0);
        expect(counts.connections).toBe(0);
      })
  );
});
