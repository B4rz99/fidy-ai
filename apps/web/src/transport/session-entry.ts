import { type InitialBrowserRequest, settleResponse } from "./initial-request";
import {
  BrowserBootstrapApi,
  type BrowserSessionBinding,
  type BrowserSessionInitialContext,
} from "@fidy/server/browser-bootstrap";
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { browserHttpClientLayer } from "./browser-http-policy";

const isRequest = Schema.is(Schema.instanceOf(Request));

const requestMethod = (...args: Parameters<typeof globalThis.fetch>): string =>
  args[1]?.method ?? (isRequest(args[0]) ? args[0].method : "GET");

export const initialRequestFetch = (initial: InitialBrowserRequest): typeof globalThis.fetch => {
  const nativeFetch = globalThis.fetch;

  const preparedFetch = (...args: Parameters<typeof globalThis.fetch>): Promise<Response> =>
    Promise.resolve().then(() => {
      const [input, init] = args;

      if (!initial.isCurrent()) {
        throw new DOMException("Authentication lifetime ended", "AbortError");
      }

      const url = isRequest(input) ? input.url : String(input);

      const network = (): ReturnType<typeof settleResponse> =>
        settleResponse(nativeFetch, input, init);

      const outcome =
        requestMethod(...args) === "GET" ? initial.takeResponse(url, network) : network();

      return outcome.then((result) => {
        if (result.status === "rejected") throw result.reason;

        return result.value;
      });
    });

  return Object.assign(preparedFetch, nativeFetch);
};

export type BrowserSessionObservation = Readonly<{
  binding: string;
  initial: Option.Option<BrowserSessionInitialContext>;
  receivedAt: number;
}>;

const observeBindingReply = (
  result: typeof BrowserSessionBinding.Type
): Effect.Effect<BrowserSessionObservation> =>
  Effect.map(Clock.currentTimeMillis, (receivedAt) => ({
    binding: result.binding ?? "none",
    initial: result.initial,
    receivedAt,
  }));

type BootstrapClient = HttpApiClient.Client<typeof BrowserBootstrapApi.groups.browserSession>;

export type BrowserSessionEntryFailure = Effect.Error<
  ReturnType<BootstrapClient["browserSession"]["binding"]>
>;

export const loadBrowserSessionEntry = ({
  apiOrigin,
  context: includeContext,
  request,
}: Readonly<{
  apiOrigin: string;
  context: boolean;
  request: Option.Option<InitialBrowserRequest>;
}>): Effect.Effect<BrowserSessionObservation, BrowserSessionEntryFailure> =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      FetchHttpClient.layer.pipe(browserHttpClientLayer("web-auth", apiOrigin))
    );

    const client = yield* HttpApiClient.makeWith(BrowserBootstrapApi, {
      baseUrl: apiOrigin,
      httpClient: Context.get(context, HttpClient.HttpClient),
    });

    const result = yield* client.browserSession.binding({
      query: includeContext
        ? {
            context: Option.exists(request, (value) => value.transactions)
              ? "transactions"
              : "application",
          }
        : {},
    });

    const entry = yield* observeBindingReply(result);

    if (!includeContext || Option.isNone(entry.initial)) return entry;
    const latest = yield* client.browserSession.binding({ query: {} });

    return (latest.binding ?? "none") === entry.binding
      ? entry
      : yield* observeBindingReply({ ...latest, initial: Option.none() });
  }).pipe(
    Effect.provideServiceEffect(
      FetchHttpClient.Fetch,
      Option.match(request, {
        onNone: () => FetchHttpClient.Fetch,
        onSome: (initial) => Effect.succeed(initialRequestFetch(initial)),
      })
    ),
    Effect.scoped
  );

export const loadBrowserSessionBinding = ({
  apiOrigin,
}: Readonly<{ apiOrigin: string }>): Effect.Effect<string, BrowserSessionEntryFailure> =>
  loadBrowserSessionEntry({ apiOrigin, context: false, request: Option.none() }).pipe(
    Effect.map((entry) => entry.binding)
  );
