import { Match, Option, Predicate, Schema } from "effect";
import { createRequire } from "node:module";
import { ProxyReport } from "./egress-proxy-report";

export type EgressSender =
  | "The test process"
  | "A redirect from the local runtime"
  | "A Worker under test"
  | "A WebSocket from the test process"
  | "A Miniflare WebSocket dispatch"
  | "A child process";

const confinedMarker = Symbol.for("fidy.egress-guard.confined-fetch");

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

export const isLoopback = (destination: URL): boolean =>
  destination.hostname === "localhost" ||
  destination.hostname === "[::1]" ||
  loopbackAddress.test(destination.hostname);

const record = (sender: EgressSender, destination: string): Error => {
  escapes.push(`${sender} addressed ${destination}`);

  return new Error(
    `${sender} addressed ${destination}, outside the local runtime. Tests reach only loopback and fixture services, so the request was refused before it left the machine (#2635).`
  );
};

export const refuseEgress =
  (sender: EgressSender) =>
  (destination: URL): Error =>
    record(sender, destination.origin);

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
    return Promise.reject(refuseEgress("A redirect from the local runtime")(target));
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

  if (!isLoopback(destination)) {
    return Promise.reject(refuseEgress("The test process")(destination));
  }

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

const confineWebSocket = (): void => {
  globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
    construct: (
      target,
      args: ConstructorParameters<typeof WebSocket>,
      newTarget: typeof WebSocket
    ): WebSocket => {
      const destination = new URL(args[0]);

      if (!isLoopback(destination)) {
        throw refuseEgress("A WebSocket from the test process")(destination);
      }

      return Reflect.construct(target, args, newTarget);
    },
  });
};

const proxyWorkerPath = Bun.fileURLToPath(import.meta.url).replace(
  /egress-guard\.ts$/u,
  "egress-proxy.worker.ts"
);

const proxyWorker = new Worker(proxyWorkerPath);

const listening = Promise.withResolvers<number>();

const flushes: Array<() => void> = [];

proxyWorker.unref();

proxyWorker.addEventListener("error", (event): void => {
  listening.reject(new Error(`The egress proxy failed to start: ${event.message} (#2635).`));
});

proxyWorker.addEventListener("message", (event: MessageEvent): void => {
  const data: unknown = event.data;

  Option.map(Schema.decodeUnknownOption(ProxyReport)(data), (report) =>
    Match.valueTags(report, {
      Listening: ({ port }): void => listening.resolve(port),
      Escape: ({ destination }): void => {
        record("A child process", destination);
      },
      Flushed: (): void => flushes.shift()?.(),
    })
  );
});

type EgressEnvironment = Readonly<
  Record<
    | "HTTP_PROXY"
    | "HTTPS_PROXY"
    | "ALL_PROXY"
    | "http_proxy"
    | "https_proxy"
    | "all_proxy"
    | "NO_PROXY"
    | "no_proxy"
    | "NODE_USE_ENV_PROXY"
    | "DO_NOT_TRACK"
    | "ALCHEMY_TELEMETRY_DISABLED"
    | "ASTRO_TELEMETRY_DISABLED"
    | "ASTRO_DISABLE_UPDATE_CHECK"
    | "WRANGLER_SEND_METRICS",
    string
  >
>;

const egressEnvironment = (port: number): EgressEnvironment => {
  const proxy = `http://127.0.0.1:${port}`;
  const local = "localhost,127.0.0.1,::1";

  return {
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    all_proxy: proxy,
    NO_PROXY: local,
    no_proxy: local,
    NODE_USE_ENV_PROXY: "1",
    DO_NOT_TRACK: "1",
    ALCHEMY_TELEMETRY_DISABLED: "1",
    ASTRO_TELEMETRY_DISABLED: "1",
    ASTRO_DISABLE_UPDATE_CHECK: "true",
    WRANGLER_SEND_METRICS: "false",
  };
};

const confineOptions =
  (environment: EgressEnvironment) =>
  (argument: unknown): void => {
    if (
      Predicate.isObject(argument) &&
      !Array.isArray(argument) &&
      Predicate.hasProperty(argument, "env") &&
      Predicate.isObject(argument.env)
    ) {
      argument.env = { ...argument.env, ...environment };
    }
  };

const confineCall =
  <Arguments extends ReadonlyArray<unknown>, Result>(
    call: (...args: Arguments) => Result,
    environment: EgressEnvironment
  ) =>
  (...args: Arguments): Result => {
    args.forEach(confineOptions(environment));

    return call(...args);
  };

const confineChildProcesses = (port: number): void => {
  const environment = egressEnvironment(port);
  const childProcess = process.getBuiltinModule("node:child_process");

  Object.assign(process.env, environment);
  Object.assign(Bun, {
    spawn: confineCall(Bun.spawn.bind(Bun), environment),
    spawnSync: confineCall(Bun.spawnSync.bind(Bun), environment),
  });
  Object.assign(childProcess, {
    spawn: confineCall(childProcess.spawn, environment),
    spawnSync: confineCall(childProcess.spawnSync, environment),
    exec: confineCall(childProcess.exec, environment),
    execSync: confineCall(childProcess.execSync, environment),
    execFile: confineCall(childProcess.execFile, environment),
    execFileSync: confineCall(childProcess.execFileSync, environment),
    fork: confineCall(childProcess.fork, environment),
  });
};

const installation = listening.promise.then((port) => {
  miniflareTransport().fetch = confinedFetch;
  globalThis.fetch = confinedFetch;
  confineWebSocket();
  confineChildProcesses(port);
});

export const confineTestEgress = (): Promise<void> => installation;

export const flushEgressReports = (): Promise<void> => {
  const flushed = Promise.withResolvers<void>();

  flushes.push(flushed.resolve);
  proxyWorker.postMessage("flush");

  return flushed.promise;
};

export const takeLocalRuntimeEscapes = (): ReadonlyArray<string> => escapes.splice(0);

export const requireLocalRuntime = (): Promise<void> =>
  flushEgressReports().then(() => {
    const escaped = takeLocalRuntimeEscapes();

    if (escaped.length > 0) {
      throw new Error(
        `Test traffic left the local runtime: ${escaped.join("; ")}. Miniflare must dispatch to the local workerd, Workers must reach providers through fixture outbound services, and child processes must stay on loopback (#2635).`
      );
    }
  });
