import { Option, Predicate } from "effect";
import {
  Miniflare,
  Headers as MiniflareHeaders,
  type MiniflareOptions,
  type WorkerOptions,
} from "miniflare";
import { isLoopback, refuseEgress } from "./egress-guard";

type Dispatch = Miniflare["dispatchFetch"];

type DispatchInput = Parameters<Dispatch>[0];

type DispatchInit = Parameters<Dispatch>[1];

const refusedWorkerEgress: NonNullable<NonNullable<WorkerOptions["dev"]>["outboundService"]> = {
  type: "fetcher",
  handler: (request): never => {
    throw refuseEgress("A Worker under test")(new URL(request.url));
  },
};

const requestOf = (input: DispatchInput): Option.Option<Exclude<DispatchInput, string | URL>> =>
  Predicate.isString(input) || !("url" in input) ? Option.none() : Option.some(input);

const destinationOf = (input: DispatchInput): URL =>
  new URL(
    Option.match(requestOf(input), {
      onNone: () => input.toString(),
      onSome: (request) => request.url,
    })
  );

const upgradesToWebSocket = (input: DispatchInput, init: DispatchInit): boolean => {
  const requestHeaders = Option.map(requestOf(input), (request) => request.headers);
  const headers = new MiniflareHeaders(init?.headers ?? Option.getOrUndefined(requestHeaders));

  return headers.get("upgrade")?.toLowerCase() === "websocket";
};

const confineWebSocketDispatch = (runtime: Miniflare): Miniflare => {
  const dispatch = runtime.dispatchFetch;

  const confined: Dispatch = (input, init) => {
    const destination = destinationOf(input);

    if (upgradesToWebSocket(input, init) && !isLoopback(destination)) {
      return Promise.reject(refuseEgress("A Miniflare WebSocket dispatch")(destination));
    }

    return dispatch(input, init);
  };

  runtime.dispatchFetch = confined;

  return runtime;
};

export const localMiniflare = (options: MiniflareOptions): Miniflare =>
  confineWebSocketDispatch(
    new Miniflare({
      ...options,
      workers: options.workers.map((worker) => ({
        ...worker,
        dev: { outboundService: refusedWorkerEgress, ...worker.dev },
      })),
    })
  );
