import { Option, Predicate } from "effect";
import { Miniflare, type MiniflareOptions, type WorkerOptions } from "miniflare";
import { createRequire } from "node:module";

type Sender = "The test process" | "A redirect from the local runtime" | "A Worker under test";

const confinedMarker = Symbol.for("fidy.local-runtime.confined-fetch");

const movedPermanently = 301;

const found = 302;

const seeOther = 303;

const temporaryRedirect = 307;

const permanentRedirect = 308;

const redirectStatuses: ReadonlySet<number> = new Set([
  movedPermanently,
  found,
  seeOther,
  temporaryRedirect,
  permanentRedirect,
]);

const redirectLimit = 20;

const loopbackAddress = /^127(?:\.\d{1,3}){3}$/u;

const escapes: Array<string> = [];

const isLoopback = (destination: URL): boolean =>
  destination.hostname === "localhost" ||
  destination.hostname === "[::1]" ||
  loopbackAddress.test(destination.hostname);

const refuse = (destination: URL, sender: Sender): Error => {
  escapes.push(`${sender} addressed ${destination.origin}`);

  return new Error(
    `${sender} addressed ${destination.origin}, outside the local runtime. Cloudflare adapter and infrastructure tests reach only loopback and fixture services, so the request was refused before it left the machine (#2635).`
  );
};

const becomesGet = (status: number, method: string): boolean =>
  status === seeOther
    ? method !== "HEAD"
    : (status === movedPermanently || status === found) && method === "POST";

const redirectedInit = (request: Request, status: number): RequestInit => {
  if (becomesGet(status, request.method)) {
    return { method: "GET", headers: request.headers, redirect: "manual" };
  }

  if (request.body !== null) {
    throw new Error(
      `The local runtime redirected a request that carries a body, which this guard cannot replay. Dispatch it with redirect: "manual" and assert the Location (#2635).`
    );
  }

  return { method: request.method, headers: request.headers, redirect: "manual" };
};

const discard = (response: Response): Promise<void> =>
  response.body === null ? Promise.resolve() : response.body.cancel();

const redirectTarget = (response: Response, origin: URL): Promise<Option.Option<URL>> => {
  const location = response.headers.get("location");

  if (!redirectStatuses.has(response.status) || location === null) {
    return Promise.resolve(Option.none());
  }

  return discard(response).then(() => Option.some(new URL(location, origin)));
};

const follow = (target: URL, init: RequestInit, hops: number): Promise<Response> => {
  if (!isLoopback(target)) {
    return Promise.reject(refuse(target, "A redirect from the local runtime"));
  }

  if (hops > redirectLimit) {
    return Promise.reject(
      new Error(`The local runtime redirected more than ${redirectLimit} times (#2635).`)
    );
  }

  return Bun.fetch(target, init).then((response) =>
    redirectTarget(response, target).then((redirect) =>
      Option.match(redirect, {
        onNone: () => response,
        onSome: (location) => follow(location, init, hops + 1),
      })
    )
  );
};

const send = (request: Request): Promise<Response> => {
  const destination = new URL(request.url);

  if (!isLoopback(destination)) return Promise.reject(refuse(destination, "The test process"));

  if (request.redirect !== "follow") return Bun.fetch(request);

  return Bun.fetch(new Request(request, { redirect: "manual" })).then((response) =>
    redirectTarget(response, destination).then((redirect) =>
      Option.match(redirect, {
        onNone: () => response,
        onSome: (location) => follow(location, redirectedInit(request, response.status), 1),
      })
    )
  );
};

const confinedFetch: typeof globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    Promise.resolve(init).then((options) => send(new Request(input, options))),
  { preconnect: (): void => undefined, [confinedMarker]: true }
);

const miniflareTransport = (): { fetch: unknown } => {
  const transport: unknown = createRequire(import.meta.url)("undici");

  if (
    !Predicate.hasProperty(transport, "fetch") ||
    (transport.fetch !== Bun.fetch && !Predicate.hasProperty(transport.fetch, confinedMarker))
  ) {
    throw new Error(
      "Miniflare's undici transport is not Bun's fetch, so tests cannot confine its requests to the local runtime (#2635)."
    );
  }

  return transport;
};

export const confineTestEgress = (): void => {
  miniflareTransport().fetch = confinedFetch;
  globalThis.fetch = confinedFetch;
};

export const takeLocalRuntimeEscapes = (): ReadonlyArray<string> => escapes.splice(0);

export const requireLocalRuntime = (): void => {
  const escaped = takeLocalRuntimeEscapes();

  if (escaped.length > 0) {
    throw new Error(
      `Test traffic left the local runtime: ${escaped.join("; ")}. Miniflare must dispatch to the local workerd, and Workers must reach providers through fixture outbound services (#2635).`
    );
  }
};

const refusedWorkerEgress: NonNullable<NonNullable<WorkerOptions["dev"]>["outboundService"]> = {
  type: "fetcher",
  handler: (request): never => {
    throw refuse(new URL(request.url), "A Worker under test");
  },
};

export const localMiniflare = (options: MiniflareOptions): Miniflare =>
  new Miniflare({
    ...options,
    workers: options.workers.map((worker) => ({
      ...worker,
      dev: { outboundService: refusedWorkerEgress, ...worker.dev },
    })),
  });
