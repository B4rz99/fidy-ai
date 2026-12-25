import { Option, Predicate, Schema } from "effect";
import { HttpClientError } from "effect/http";

const firstRefusalStatus = 300;

const firstServerFailureStatus = 500;

export const isUnanswered = (failure: unknown): boolean => {
  if (Schema.isSchemaError(failure)) return false;

  if (!HttpClientError.isHttpClientError(failure)) return true;

  const response = Option.fromNullishOr(failure.response);

  return Option.match(response, {
    onNone: () => Predicate.isTagged(failure.reason, "TransportError"),
    onSome: ({ status }) => status < firstRefusalStatus || status >= firstServerFailureStatus,
  });
};
