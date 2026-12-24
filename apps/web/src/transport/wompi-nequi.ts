import {
  Clock,
  Console,
  Data,
  Duration,
  Effect,
  Function,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { UnknownJsonString, jsonStringSchema } from "@/schema-compatibility";
import {
  type WompiFetch,
  readBoundedWompiResponse,
  wompiTokenizationOrigin,
} from "./wompi-tokenization";
import { reportBrowserDefect } from "./browser-defects";

export class NequiAuthorizationFailed extends Data.TaggedError("NequiAuthorizationFailed")<{
  readonly reason: "declined" | "unavailable" | "expired";
}> {}

class NequiStatusUnavailable extends Data.TaggedError("NequiStatusUnavailable")<{
  readonly failure: "transport" | "timeout" | "408" | "429" | "5xx";
}> {}

const maximumTokenCharacters = 4096;

const authorizationLifetimeMillis = 300_000;

const approvalCheckInterval = Duration.fromInputUnsafe("3 seconds");

const providerRequestLimit = Duration.fromInputUnsafe("15 seconds");

const requestTimeoutStatus = 408;

const tooManyRequestsStatus = 429;

const firstServerFailureStatus = 500;

const TokenResponse = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String.check(
      Schema.isPattern(/^nequi_(?:test|prod)_[A-Za-z0-9_-]+$/u),
      Schema.isMaxLength(maximumTokenCharacters)
    ),
    status: Schema.Literals(["PENDING", "APPROVED", "DECLINED", "ERROR"]),
  }),
});

const PhoneNumber = Schema.String.check(Schema.isPattern(/^3[0-9]{9}$/u));

const NequiRequest = jsonStringSchema(Schema.Struct({ phone_number: PhoneNumber }));

const decodeJson = Schema.decodeUnknownResult(UnknownJsonString);

const decodeToken = Schema.decodeUnknownResult(TokenResponse);

const failure = (): NequiAuthorizationFailed =>
  new NequiAuthorizationFailed({ reason: "unavailable" });

const expired = (): NequiAuthorizationFailed => new NequiAuthorizationFailed({ reason: "expired" });

const transientStatus = (status: number): Option.Option<NequiStatusUnavailable["failure"]> => {
  if (status === requestTimeoutStatus) return Option.some("408");

  if (status === tooManyRequestsStatus) return Option.some("429");

  return status >= firstServerFailureStatus ? Option.some("5xx") : Option.none();
};

const requestToken = (
  input: Readonly<{
    url: string;
    publicKey: string;
    fetchImplementation: WompiFetch;
    body: Option.Option<string>;
    limit: Duration.Duration;
  }>
): Effect.Effect<
  Readonly<{ token: string; status: typeof TokenResponse.Type.data.status }>,
  NequiAuthorizationFailed | NequiStatusUnavailable
> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        input.fetchImplementation(input.url, {
          method: Option.isNone(input.body) ? "GET" : "POST",
          headers: {
            authorization: `Bearer ${input.publicKey}`,
            "content-type": "application/json",
          },
          credentials: "omit",
          redirect: "manual",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          signal,
          ...Option.match(input.body, {
            onNone: () => ({}),
            onSome: (body) => ({ body }),
          }),
        }),
      catch: () => new NequiStatusUnavailable({ failure: "transport" }),
    });

    if (!response.ok) {
      yield* Effect.sync(() => {
        response.body?.cancel().catch(() => reportBrowserDefect("client_defect"));
      });

      return yield* Option.match(transientStatus(response.status), {
        onNone: () => Effect.fail(failure()),
        onSome: (transient) => Effect.fail(new NequiStatusUnavailable({ failure: transient })),
      });
    }

    const text = yield* readBoundedWompiResponse(response).pipe(
      Effect.catchTags({
        CardTokenizationFailed: () => Effect.fail(failure()),
        WompiResponseInterrupted: () =>
          Effect.fail(new NequiStatusUnavailable({ failure: "transport" })),
      })
    );

    const json = decodeJson(text);

    if (Result.isFailure(json)) return yield* failure();
    const decoded = decodeToken(json.success);

    if (Result.isFailure(decoded)) return yield* failure();

    return { token: decoded.success.data.id, status: decoded.success.data.status };
  }).pipe(
    Effect.timeoutOrElse({
      duration: input.limit,
      orElse: () => Effect.fail(new NequiStatusUnavailable({ failure: "timeout" })),
    })
  );

const remainingLifetime = (
  deadline: number
): Effect.Effect<Duration.Duration, NequiAuthorizationFailed> =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now >= deadline ? Effect.fail(expired()) : Effect.succeed(Duration.millis(deadline - now))
  );

type NequiAuthorizationInput = Readonly<{
  publicKey: string;
  phoneNumber: Redacted.Redacted<string>;
  fetchImplementation: WompiFetch;
  clearPhone: () => void;
  onAwaiting: () => void;
}>;

type TokenObservation = Effect.Success<ReturnType<typeof requestToken>>;

const initiateAuthorization = (
  input: NequiAuthorizationInput,
  authorization: Readonly<{ origin: string; deadline: number }>
): Effect.Effect<TokenObservation, NequiAuthorizationFailed> =>
  Effect.gen(function* () {
    const phone = yield* input.phoneNumber.pipe(
      Redacted.value,
      Schema.decodeEffect(PhoneNumber),
      Effect.mapError(failure)
    );

    const body = yield* Schema.encodeEffect(NequiRequest)({ phone_number: phone }).pipe(
      Effect.mapError(failure)
    );

    const remaining = yield* remainingLifetime(authorization.deadline);

    return yield* requestToken({
      url: `${authorization.origin}/v1/tokens/nequi`,
      publicKey: input.publicKey,
      fetchImplementation: input.fetchImplementation,
      body: Option.some(body),
      limit: providerRequestLimit.pipe(Duration.min(remaining)),
    }).pipe(Effect.catchTag("NequiStatusUnavailable", () => Effect.fail(failure())));
  });

const notify = (callback: () => void): Effect.Effect<void> =>
  Effect.sync(callback).pipe(
    Effect.catchDefect(() => Effect.sync(() => reportBrowserDefect("client_defect")))
  );

const reportToleratedStatusRead = (unavailable: NequiStatusUnavailable): Effect.Effect<void> =>
  Console.info("fidy.browser.transport", {
    component: "browser",
    operation: "browser.transport",
    boundary: "wompi-nequi-status",
    outcome: "tolerated",
    error: unavailable.failure,
  });

const approvalObserved = (
  observation: Option.Option<TokenObservation>,
  token: Redacted.Redacted<string>,
  deadline: number
): Effect.Effect<boolean, NequiAuthorizationFailed> =>
  Effect.gen(function* () {
    yield* remainingLifetime(deadline);

    if (Option.isNone(observation)) return false;
    const { value } = observation;

    if (value.token !== Redacted.value(token)) return yield* failure();

    if (value.status === "APPROVED") return true;

    if (value.status === "DECLINED") {
      return yield* new NequiAuthorizationFailed({ reason: "declined" });
    }

    if (value.status !== "PENDING") return yield* failure();

    return false;
  });

const waitForApproval = (
  input: NequiAuthorizationInput,
  initial: TokenObservation,
  authorization: Readonly<{ origin: string; token: Redacted.Redacted<string>; deadline: number }>
): Effect.Effect<Redacted.Redacted<string>, NequiAuthorizationFailed> =>
  Effect.gen(function* () {
    const { origin, token, deadline } = authorization;
    const url = `${origin}/v1/tokens/nequi/${token.pipe(Redacted.value, encodeURIComponent)}`;
    let current = Option.some(initial);
    let awaitingNotified = false;

    while (!(yield* approvalObserved(current, token, deadline))) {
      if (!awaitingNotified) {
        awaitingNotified = true;
        yield* notify(input.onAwaiting);
      }

      const untilCheck = yield* remainingLifetime(deadline);
      yield* Effect.sleep(approvalCheckInterval.pipe(Duration.min(untilCheck)));
      const remaining = yield* remainingLifetime(deadline);

      current = yield* requestToken({
        url,
        publicKey: input.publicKey,
        fetchImplementation: input.fetchImplementation,
        body: Option.none(),
        limit: providerRequestLimit.pipe(Duration.min(remaining)),
      }).pipe(
        Effect.asSome,
        Effect.catchTag("NequiStatusUnavailable", (unavailable) =>
          reportToleratedStatusRead(unavailable).pipe(Effect.as(Option.none()))
        )
      );
    }

    return token;
  });

export const withApprovedNequiWithWompi: {
  <A, E, R>(
    consume: (token: Redacted.Redacted<string>) => Effect.Effect<A, E, R>
  ): (input: NequiAuthorizationInput) => Effect.Effect<A, NequiAuthorizationFailed | E, R>;
  <A, E, R>(
    input: NequiAuthorizationInput,
    consume: (token: Redacted.Redacted<string>) => Effect.Effect<A, E, R>
  ): Effect.Effect<A, NequiAuthorizationFailed | E, R>;
} = Function.dual(
  2,
  <A, E, R>(
    input: NequiAuthorizationInput,
    consume: (token: Redacted.Redacted<string>) => Effect.Effect<A, E, R>
  ): Effect.Effect<A, NequiAuthorizationFailed | E, R> =>
    Effect.suspend(() => {
      let ownedToken: Option.Option<Redacted.Redacted<string>> = Option.none();
      let phoneCleared = false;

      const clearPhone = Effect.suspend(() => {
        if (phoneCleared) return Effect.void;
        phoneCleared = true;
        Redacted.wipeUnsafe(input.phoneNumber);

        return notify(input.clearPhone);
      });

      const authorize = Effect.gen(function* () {
        const deadline = (yield* Clock.currentTimeMillis) + authorizationLifetimeMillis;

        const origin = yield* wompiTokenizationOrigin(input.publicKey).pipe(
          Effect.mapError(failure)
        );

        const initial = yield* initiateAuthorization(input, { origin, deadline }).pipe(
          Effect.ensuring(clearPhone)
        );

        const prefix = input.publicKey.startsWith("pub_test_") ? "nequi_test_" : "nequi_prod_";

        if (!initial.token.startsWith(prefix)) return yield* failure();
        const token = Redacted.make(initial.token);
        ownedToken = Option.some(token);

        return yield* waitForApproval(input, initial, { origin, token, deadline });
      });

      const wipeToken = Effect.sync(() => {
        if (Option.isSome(ownedToken)) Redacted.wipeUnsafe(ownedToken.value);
        ownedToken = Option.none();
      });

      return authorize.pipe(
        Effect.flatMap(consume),
        Effect.ensuring(clearPhone),
        Effect.ensuring(wipeToken)
      );
    })
);
