import { Data, Effect, Option, Redacted, Schema } from "effect";
import type { ProviderOidcHttpService } from "~/outbound-http/declarations";
import { ProviderVerificationFailure } from "./token-contract";

const OidcRequest = Data.taggedEnum<Parameters<ProviderOidcHttpService["execute"]>[0]>();

const successStatus = 200;

const maximumTokenLength = 16384;

const TokenResponse = Schema.Struct({
  id_token: Schema.String.check(Schema.isMaxLength(maximumTokenLength)),
});

const TokenRefusal = Schema.Struct({
  error: Schema.Literals(["invalid_client", "invalid_grant"]),
});

export const verificationFailure =
  (reason: ProviderVerificationFailure["reason"]) =>
  (cause: unknown): ProviderVerificationFailure =>
    new ProviderVerificationFailure({ reason, cause: Option.some(cause) });

export const exchangeToken = ({
  http,
  code,
  verifier,
}: Readonly<{
  http: ProviderOidcHttpService;
  code: string;
  verifier: string;
}>): Effect.Effect<typeof TokenResponse.Type, ProviderVerificationFailure> =>
  Effect.gen(function* () {
    const response = yield* http
      .execute(
        OidcRequest.TokenExchange({
          code: Redacted.make(code),
          verifier: Redacted.make(verifier),
        })
      )
      .pipe(Effect.mapError(verificationFailure("token_transport_failed")));

    if (response.status !== successStatus) {
      const refusal = Schema.decodeOption(Schema.fromJsonString(TokenRefusal))(
        new TextDecoder().decode(response.body)
      );

      if (Option.isSome(refusal)) {
        return yield* new ProviderVerificationFailure({
          reason:
            refusal.value.error === "invalid_client"
              ? "token_invalid_client"
              : "token_invalid_grant",
          cause: Option.none(),
        });
      }

      return yield* new ProviderVerificationFailure({
        reason: "token_refused",
        cause: Option.none(),
      });
    }

    return yield* Schema.decodeEffect(Schema.fromJsonString(TokenResponse))(
      new TextDecoder().decode(response.body)
    ).pipe(Effect.mapError(verificationFailure("token_response_invalid")));
  });
