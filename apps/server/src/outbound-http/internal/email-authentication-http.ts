import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpBody, type HttpClient, HttpClientRequest } from "effect/http";
import {
  type DkimKeyLookupService,
  type GmailForwardingHttpService,
  OutboundHttpFailure,
} from "~/outbound-http/declarations";
import { isGmailConfirmation } from "~/ingestion/decisions.pure";
import { providerTransport } from "./transport";

const dnsQueryUrl = "https://cloudflare-dns.com/dns-query";

const maximumDnsResponseBytes = 16_384;

const maximumConfirmationResponseBytes = 262_144;

const txtType = 16;

const noError = 0;

const nonExistentDomain = 3;

const successStatus = 200;

const redirectStatus = 300;

const DnsTxtResponse = Schema.fromJsonString(
  Schema.Struct({
    Status: Schema.Int,
    Answer: Schema.Struct({ type: Schema.Int, data: Schema.String }).pipe(
      Schema.Array,
      Schema.optionalKey
    ),
  })
);

const noRecords: ReadonlyArray<string> = [];

const characterString = /"((?:[^"\\]|\\.)*)"/gu;

const escaped = /\\([0-9]{3}|.)/gu;

const invalidResponse = (status: number): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "response-body-failed",
    responseStatus: Option.some(status),
    responseHeaders: {},
  });

const timedOut = (): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "transport-failed",
    responseStatus: Option.none(),
    responseHeaders: {},
  });

const unavailableDestination = (): OutboundHttpFailure =>
  new OutboundHttpFailure({
    reason: "invalid-destination",
    responseStatus: Option.none(),
    responseHeaders: {},
  });

const unescapeCharacters = (value: string): string =>
  value.replaceAll(escaped, (_, escape: string) =>
    /^[0-9]{3}$/u.test(escape) ? String.fromCharCode(Number(escape)) : escape
  );

const txtValue = (data: string): Option.Option<string> => {
  const matches = [...data.matchAll(characterString)];

  const strings = matches.flatMap((match) =>
    match[1] === undefined ? [] : [unescapeCharacters(match[1])]
  );

  return strings.length === 0 || strings.length !== matches.length
    ? Option.none()
    : Option.some(strings.join(""));
};

export const dnsTxtHttp = (client: HttpClient.HttpClient): DkimKeyLookupService => {
  const http = providerTransport("cloudflare-dns")(client);

  return {
    txt: Effect.fn(function* (name: string) {
      const response = yield* http
        .execute(
          HttpClientRequest.get(dnsQueryUrl).pipe(
            HttpClientRequest.setUrlParams({ name, type: "TXT" }),
            HttpClientRequest.setHeader("accept", "application/dns-json")
          ),
          maximumDnsResponseBytes
        )
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            credentials: "omit",
            redirect: "manual",
          }),
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.fail(timedOut()) })
        );

      if (response.status !== successStatus) return yield* invalidResponse(response.status);

      const decoded = yield* Schema.decodeEffect(DnsTxtResponse)(
        new TextDecoder().decode(response.body)
      ).pipe(Effect.mapError(() => invalidResponse(response.status)));

      if (decoded.Status === nonExistentDomain) return noRecords;

      if (decoded.Status !== noError) return yield* invalidResponse(response.status);

      const records = Option.match(Option.fromUndefinedOr(decoded.Answer), {
        onNone: (): ReadonlyArray<Option.Option<string>> => [],
        onSome: (answers) =>
          answers
            .filter((answer) => answer.type === txtType)
            .map((answer) => txtValue(answer.data)),
      });

      return yield* Effect.fromOption(Option.all(records), () => invalidResponse(response.status));
    }),
  };
};

const confirmationSubmit = (confirmation: URL): HttpClientRequest.HttpClientRequest =>
  HttpClientRequest.post(confirmation, {
    body: HttpBody.text("", "application/x-www-form-urlencoded"),
  });

export const gmailForwardingHttp = (client: HttpClient.HttpClient): GmailForwardingHttpService => {
  const http = providerTransport("google")(client);

  return {
    confirm: (confirmation) =>
      !isGmailConfirmation(confirmation)
        ? Effect.fail(unavailableDestination())
        : http.execute(confirmationSubmit(confirmation), maximumConfirmationResponseBytes).pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              credentials: "omit",
              redirect: "manual",
            }),
            Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(timedOut()) }),
            Effect.map(
              (response) => response.status >= successStatus && response.status < redirectStatus
            )
          ),
  };
};
