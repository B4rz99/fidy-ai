import { Cause, Effect, Exit, Match, Option, Predicate, Schema, Stream } from "effect";
import {
  Headers,
  HttpClient,
  type HttpClientError,
  type HttpClientRequest,
  type HttpClientResponse,
  HttpMethod,
} from "effect/http";

import {
  type DeclaredOutcome,
  ProviderSpanMetadata,
  TelemetryAttempt,
  type TelemetryCode,
  TelemetryHttpStatus,
  type TelemetryService,
} from "~/observability/declarations";
import {
  Telemetry,
  projectExternalHttpOutcome,
  projectExternalHttpRequest,
  projectExternalHttpResponse,
} from "~/observability/operations";
import { BoundedBytesExceeded, collectBoundedBytes } from "./bounded-bytes";
import { OutboundHttpFailure, type OutboundHttpResponse } from "~/outbound-http/declarations";

type OutboundHttpProvider = Exclude<TelemetryCode<"provider">, "cloudflare-workers">;

type OutboundHttpPolicy = Readonly<{
  propagateTrace: boolean;
  redactedHeaders: ReadonlyArray<string>;
  retainedResponseHeaders: ReadonlyArray<string>;
}>;

const outboundHttpPolicies: Readonly<Record<OutboundHttpProvider, OutboundHttpPolicy>> = {
  openai: {
    propagateTrace: false,
    redactedHeaders: ["authorization"],
    retainedResponseHeaders: ["content-type"],
  },
  bancolombia: {
    propagateTrace: false,
    redactedHeaders: ["authorization"],
    retainedResponseHeaders: [],
  },
  github: { propagateTrace: false, redactedHeaders: [], retainedResponseHeaders: ["location"] },
  microsoft: { propagateTrace: false, redactedHeaders: [], retainedResponseHeaders: [] },
  google: { propagateTrace: false, redactedHeaders: [], retainedResponseHeaders: [] },
  apple: { propagateTrace: false, redactedHeaders: [], retainedResponseHeaders: [] },
  "cloudflare-access": {
    propagateTrace: false,
    redactedHeaders: ["cf-access-token"],
    retainedResponseHeaders: [],
  },
  "cloudflare-dns": {
    propagateTrace: false,
    redactedHeaders: [],
    retainedResponseHeaders: [],
  },
  kapso: {
    propagateTrace: false,
    redactedHeaders: ["x-api-key"],
    retainedResponseHeaders: [],
  },
  resend: {
    propagateTrace: false,
    redactedHeaders: ["authorization", "idempotency-key"],
    retainedResponseHeaders: [],
  },
  wompi: {
    propagateTrace: false,
    redactedHeaders: ["authorization"],
    retainedResponseHeaders: [],
  },
};

const retainedHeaders = (headers: Headers.Headers, names: ReadonlyArray<string>): Headers.Headers =>
  Headers.fromInput(
    Object.fromEntries(names.flatMap((name) => (name in headers ? [[name, headers[name]]] : [])))
  );

const responseFailure = (
  response: HttpClientResponse.HttpClientResponse,
  retainedHeaderNames: ReadonlyArray<string>
): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "transport-failed",
    responseStatus: Option.some(response.status),
    responseHeaders: retainedHeaders(response.headers, retainedHeaderNames),
  });

const requestFailure = (): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "transport-failed",
    responseStatus: Option.none(),
    responseHeaders: Headers.empty,
  });

const transportFailure = (
  error: HttpClientError.HttpClientError,
  retainedHeaderNames: ReadonlyArray<string>
): OutboundHttpFailure =>
  Match.value(error.reason).pipe(
    Match.tagsExhaustive({
      StatusCodeError: (reason) => responseFailure(reason.response, retainedHeaderNames),
      DecodeError: (reason) => responseFailure(reason.response, retainedHeaderNames),
      EmptyBodyError: (reason) => responseFailure(reason.response, retainedHeaderNames),
      TransportError: requestFailure,
      EncodeError: requestFailure,
      InvalidUrlError: requestFailure,
    })
  );

const responseBodyFailure = (
  status: number,
  responseHeaders: Headers.Headers
): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "response-body-failed",
    responseStatus: Option.some(status),
    responseHeaders,
  });

const collectResponse = (
  response: HttpClientResponse.HttpClientResponse,
  maximumBytes: number,
  retainedHeaderNames: ReadonlyArray<string>
): Effect.Effect<OutboundHttpResponse, OutboundHttpFailure> => {
  const responseHeaders = retainedHeaders(response.headers, retainedHeaderNames);
  const declaredLength = Number(response.headers["content-length"] ?? 0);

  const read =
    declaredLength > maximumBytes
      ? response.stream.pipe(
          Stream.toPull,
          Effect.andThen(Effect.fail(new BoundedBytesExceeded({ maximumBytes }))),
          Effect.scoped
        )
      : collectBoundedBytes(response.stream, maximumBytes);

  return read.pipe(
    Effect.catchReason("HttpClientError", "EmptyBodyError", () =>
      Effect.succeed(new Uint8Array(0))
    ),
    Effect.mapError((error) =>
      Predicate.isTagged(error, "BoundedBytesExceeded")
        ? new OutboundHttpFailure({
            reason: "response-too-large",
            responseStatus: Option.some(response.status),
            responseHeaders,
          })
        : responseBodyFailure(response.status, responseHeaders)
    ),
    Effect.map((body) => ({ status: response.status, headers: responseHeaders, body }))
  );
};

const transportOutcome = <A, E>(exit: Exit.Exit<A, E>): "response" | "interrupted" | "failure" => {
  if (Exit.isSuccess(exit)) return "response";

  return Cause.hasInterrupts(exit.cause) ? "interrupted" : "failure";
};

const annotateOutcome = <A, E>(exit: Exit.Exit<A, E>): Effect.Effect<void> =>
  exit.pipe(transportOutcome, projectExternalHttpOutcome, Effect.annotateCurrentSpan);

type TransportExit = Exit.Exit<OutboundHttpResponse, OutboundHttpFailure>;

const serverFailureStatus = 500;

const rejectedStatus = 400;

const responseStatus = (exit: TransportExit): Option.Option<TelemetryHttpStatus> => {
  const status = Exit.isSuccess(exit)
    ? Option.some(exit.value.status)
    : exit.cause.pipe(
        Cause.findErrorOption,
        Option.flatMap((failure) => failure.responseStatus)
      );

  return Option.flatMap(status, Schema.decodeUnknownOption(TelemetryHttpStatus));
};

const providerOutcome = (exit: TransportExit): DeclaredOutcome => {
  if (Exit.isFailure(exit)) {
    if (
      Cause.hasInterrupts(exit.cause) &&
      !Cause.hasDies(exit.cause) &&
      !Cause.hasFails(exit.cause)
    ) {
      return { outcome: "interrupted", error: Option.none(), retryable: false };
    }

    const failure = Cause.findErrorOption(exit.cause);

    const error = Cause.hasDies(exit.cause)
      ? "unexpected_defect"
      : Option.match(failure, {
          onNone: () => "provider_unavailable" as const,
          onSome: (value) => {
            switch (value.reason) {
              case "response-too-large":
                return "capacity_exceeded";
              case "response-body-failed":
                return "invalid_response";
              case "transport-failed":
              case "invalid-destination":
                return "provider_unavailable";
            }
          },
        });

    return { outcome: "failed", error: Option.some(error), retryable: false };
  }

  if (exit.value.status >= serverFailureStatus) {
    return { outcome: "failed", error: Option.some("provider_unavailable"), retryable: false };
  }

  if (exit.value.status >= rejectedStatus) {
    return { outcome: "rejected", error: Option.none(), retryable: false };
  }

  return { outcome: "succeeded", error: Option.none(), retryable: false };
};

const recordProviderExit = (
  telemetry: TelemetryService,
  exit: TransportExit
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const status = responseStatus(exit);

    if (Option.isSome(status)) yield* telemetry.recordResponseStatus(status.value);
    yield* telemetry.recordOutcome(providerOutcome(exit));
  });

const observeProviderAttempt = (
  provider: OutboundHttpProvider,
  work: Effect.Effect<OutboundHttpResponse, OutboundHttpFailure>
): Effect.Effect<OutboundHttpResponse, OutboundHttpFailure> =>
  Telemetry.pipe(
    Effect.serviceOption,
    Effect.flatMap((service) =>
      Option.match(service, {
        onNone: () => work,
        onSome: (telemetry) =>
          telemetry.span(
            {
              component: "api",
              operation: "provider.request",
              trigger: "api",
              spanOperation: "http.client",
              workKind: "provider_call",
              metadata: ProviderSpanMetadata.make({
                provider,
                attempt: TelemetryAttempt.make(1),
                status: Option.none(),
              }),
            },
            Effect.onExit(work, (exit) => recordProviderExit(telemetry, exit))
          ),
      })
    )
  );

const suppressHeaders = (): boolean => false;

const suppressAutomaticSpan = (): boolean => true;

type ProviderTransport = Readonly<{
  execute: (
    request: HttpClientRequest.HttpClientRequest,
    maximumResponseBytes: number
  ) => Effect.Effect<OutboundHttpResponse, OutboundHttpFailure>;
}>;

export const providerTransport =
  (provider: OutboundHttpProvider) =>
  (client: HttpClient.HttpClient): ProviderTransport => {
    const policy = outboundHttpPolicies[provider];

    const protectedClient = HttpClient.transform(client, (requestEffect) =>
      Effect.gen(function* () {
        const inheritedRedactions = yield* Headers.CurrentRedactedNames;

        return yield* requestEffect.pipe(
          Effect.provideService(Headers.CurrentRedactedNames, [
            ...inheritedRedactions,
            ...policy.redactedHeaders,
          ]),
          Effect.provideService(HttpClient.TracerHeaderFilter, suppressHeaders),
          Effect.provideService(HttpClient.TracerPropagationEnabled, policy.propagateTrace),
          Effect.provideService(HttpClient.TracerDisabledWhen, suppressAutomaticSpan)
        );
      })
    );

    return {
      execute: (request, maximumResponseBytes) =>
        protectedClient.execute(request).pipe(
          Effect.mapError((error) => transportFailure(error, policy.retainedResponseHeaders)),
          Effect.tap((response) =>
            Effect.annotateCurrentSpan(projectExternalHttpResponse(response.status))
          ),
          Effect.flatMap((response) =>
            collectResponse(response, maximumResponseBytes, policy.retainedResponseHeaders)
          ),
          Effect.exit,
          Effect.tap(annotateOutcome),
          Effect.withSpan("provider.request", {
            kind: "client",
            attributes: HttpMethod.isHttpMethod(request.method)
              ? projectExternalHttpRequest(request.method, provider)
              : { "fidy.provider": provider },
          }),
          Effect.flatMap(
            Exit.match({
              onFailure: Effect.failCause,
              onSuccess: Effect.succeed,
            })
          ),
          (work) => observeProviderAttempt(provider, work)
        ),
    };
  };
