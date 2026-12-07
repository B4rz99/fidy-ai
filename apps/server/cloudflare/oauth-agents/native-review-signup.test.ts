import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { DateTime, Effect, Predicate, Schema } from "effect";
import { expect } from "vitest";
import {
  type OAuthReviewChoice,
  oauthIssuer,
  oauthPaths,
} from "../../src/shell/oauth-agents/contract";
import { type PATScope } from "../../src/core/tokens/contract";
import { defaultOAuthConnectionLifetimeDays } from "../../src/core/oauth-agents/contract";
import { webSignupDisclosure } from "../../src/shell/consent/operations";
import { browser } from "../browser-bootstrap.test-fixture";
import { native, nativeBrowserPlatform } from "../user-store.test-fixture";
import { publicClient } from "../native-grant.test-fixture";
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

        const completed = yield* post("/web/providers/google/complete", {
          ...begun,
          review: choice,
        });

        expect(completed.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            status: Schema.Literal("connected"),
            connectionId: Schema.String,
            callback: Schema.String,
          })
        )(yield* native(() => completed.json()));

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
        const { start } = yield* publicClient(runtime, ["read", "write"]);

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

        const completion = {
          ...begun,
          review: choiceOf(requestId, projected.reviewedAt, ["read", "write"]),
        };

        const completed = yield* post("/web/providers/google/complete", completion);
        expect(completed.status).toBe(200);
        yield* native(() => completed.arrayBuffer());

        const retried = yield* post("/web/providers/google/complete", completion);
        expect(retried.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            status: Schema.Literal("connected"),
            connectionId: Schema.String,
            callback: Schema.String,
          })
        )(yield* native(() => retried.json()));

        expect(new URL(connected.callback).searchParams.get("code")).not.toBe("");

        const wrongVerifier = yield* post("/web/providers/google/complete", {
          ...completion,
          privateVerifier: "A" + completion.privateVerifier.slice(1),
        });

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

        const completed = yield* post("/web/providers/google/complete", {
          ...proof,
          review: choice,
        });

        expect(completed.status).toBe(200);

        const connected = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            status: Schema.Literal("connected"),
            connectionId: Schema.String,
            callback: Schema.String,
          })
        )(yield* native(() => completed.json()));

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
        ).toEqual([{ users: 1, trials: 1, connections: 1, processing: 0 }]);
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
      const completed = yield* post("/web/providers/google/complete", proof);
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
});
