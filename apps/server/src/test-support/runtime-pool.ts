import { Effect, Exit, FileSystem, Option, Predicate, Schema, Scope } from "effect";
import { type Miniflare, PLUGINS } from "miniflare";

type PooledRuntime = Readonly<{
  runtime: Miniflare;
  directory: string;
  scope: Scope.Closeable;
  recordLogs: (sink: LogSink) => void;
}>;

export type LogSink = Readonly<{ push(line: string): number | void }>;

type RuntimeRequest = Readonly<{
  ceiling: string;
  logs: LogSink;
  deployment: Readonly<Record<string, string>>;
}>;

export type RuntimeLaunch = RuntimeRequest & Readonly<{ directory: string }>;

const NamespaceOwner = Schema.Struct({
  worker: Schema.Struct({
    durableObjectNamespaces: Schema.Array(Schema.Struct({ className: Schema.String })),
  }),
});

const ownsNamespaces = Schema.is(NamespaceOwner);

const allowEviction = (services: unknown): void => {
  const all: ReadonlyArray<unknown> = Array.isArray(services) ? services : [];

  for (const { worker } of all.filter(ownsNamespaces)) {
    for (const namespace of worker.durableObjectNamespaces) {
      Object.assign(namespace, { preventEviction: false });
    }
  }
};

type PluginOptions = Readonly<{ tmpPath: string }>;

type PluginServices = ReadonlyArray<Readonly<{ name: string }>>;

type ServicePlugin = Readonly<{
  getServices: (options: PluginOptions) => PluginServices | Promise<PluginServices>;
}>;

const isServicePlugin = (plugin: unknown): plugin is ServicePlugin =>
  Predicate.hasProperty(plugin, "getServices") && Predicate.isFunction(plugin.getServices);

const makeResettable = (plugin: unknown): void => {
  if (!isServicePlugin(plugin)) {
    throw new Error("Miniflare no longer exposes the plugin services the runtime pool resets");
  }

  const getServices = plugin.getServices.bind(plugin);

  Object.assign(plugin, {
    getServices: (options: PluginOptions) =>
      Promise.resolve(getServices(options)).then((services) => {
        allowEviction(services);

        return services;
      }),
  });
};

makeResettable(PLUGINS.queues);

makeResettable(PLUGINS.workflows);

const resetWorkerName = "runtime-reset";

export const resetWorker = {
  config: {
    type: "worker" as const,
    name: resetWorkerName,
    compatibilityDate: "2026-09-08",
    compatibilityFlags: ["unsafe_module"],
    manifest: {
      mainModule: "index.mjs",
      modules: {
        "index.mjs": {
          type: "esm" as const,
          contents: `import unsafe from "workerd:unsafe";
            export default {
              fetch: () => unsafe.deleteAllDurableObjects().then(() => new Response(null, { status: 204 })),
            };`,
        },
      },
    },
  },
};

const idleLimit = 2;

type IdleRuntime = Readonly<{ key: string; pooled: PooledRuntime }>;

const idle: Array<IdleRuntime> = [];

const discardRuntime = ({ scope }: PooledRuntime): Effect.Effect<void> =>
  Scope.close(scope, Exit.void);

const directories = new WeakMap<Miniflare, string>();

const resetLiveObjects = (runtime: Miniflare): Promise<void> =>
  runtime
    .getWorker(resetWorkerName)
    .then((worker) => worker.fetch("https://fixture.invalid/reset"))
    .then((response) =>
      response.ok ? undefined : Promise.reject(new Error("The runtime did not reset"))
    );

const removeFile = (path: string): Promise<void> =>
  Bun.file(path)
    .delete()
    .catch((failure: unknown) =>
      Bun.file(path)
        .exists()
        .then((remains) => (remains ? Promise.reject(failure) : undefined))
    );

const removeEvictedObjects = (directory: string): Promise<void> =>
  Array.fromAsync(new Bun.Glob("**/*.sqlite*").scan({ cwd: directory, absolute: true }))
    .then((files) => Promise.all(files.map(removeFile)))
    .then(() => undefined);

export const resetRuntime = (runtime: Miniflare): Effect.Effect<boolean> => {
  const directory = directories.get(runtime);

  if (directory === undefined) return Effect.succeed(false);

  return Effect.tryPromise(() =>
    resetLiveObjects(runtime)
      .then(() => removeEvictedObjects(directory))
      .then(() => resetLiveObjects(runtime))
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );
};

const takeIdleRuntime = (key: string): Option.Option<PooledRuntime> => {
  const index = idle.findIndex((entry) => entry.key === key);

  return index === -1
    ? Option.none()
    : Option.fromUndefinedOr(idle.splice(index, 1)[0]).pipe(Option.map(({ pooled }) => pooled));
};

const returnRuntime = ({ key, pooled }: IdleRuntime): Effect.Effect<void> =>
  resetRuntime(pooled.runtime).pipe(
    Effect.flatMap((clean) => {
      if (!clean) return discardRuntime(pooled);
      idle.push({ key, pooled });

      return Effect.forEach(
        idle.splice(0, idle.length - idleLimit),
        (evicted) => discardRuntime(evicted.pooled),
        { discard: true }
      );
    })
  );

type CreateRuntime = (launch: RuntimeLaunch) => Miniflare;

const dispose = (runtime: Miniflare): Effect.Effect<void> =>
  Effect.tryPromise(() => runtime.dispose()).pipe(Effect.orDie);

const startRuntime = Effect.fnUntraced(function* (
  { fs, create }: Readonly<{ fs: FileSystem.FileSystem; create: CreateRuntime }>,
  { ceiling, deployment }: RuntimeRequest
) {
  const scope = yield* Scope.make();

  const directory = yield* fs
    .makeTempDirectoryScoped({ prefix: "fidy-user-store-" })
    .pipe(Scope.provide(scope), Effect.orDie);

  let sink: LogSink = [];
  const logs: LogSink = { push: (line) => sink.push(line) };
  const runtime = create({ directory, ceiling, logs, deployment });
  directories.set(runtime, directory);
  yield* Scope.addFinalizer(scope, dispose(runtime));

  return {
    runtime,
    directory,
    scope,
    recordLogs: (next: LogSink): void => {
      sink = next;
    },
  } satisfies PooledRuntime;
});

export const leaseRuntime = Effect.fnUntraced(function* ({
  mode,
  create,
}: Readonly<{ mode: string; create: CreateRuntime }>) {
  const platformScope = yield* Scope.Scope;
  const fs = yield* FileSystem.FileSystem;
  const lease = { starts: 0, ended: false, pooled: Option.none<PooledRuntime>() };

  const startFirst = Effect.fnUntraced(function* (request: RuntimeRequest) {
    const { ceiling, deployment, logs } = request;
    const key = [mode, ceiling, ...Object.entries(deployment).toSorted().flat()].join("\n");
    const reused = takeIdleRuntime(key);

    const pooled = Option.isSome(reused)
      ? reused.value
      : yield* startRuntime({ fs, create }, request);

    pooled.recordLogs(logs);

    lease.pooled = Option.some(pooled);

    const release = Effect.suspend(() =>
      lease.starts === 1 ? returnRuntime({ key, pooled }) : discardRuntime(pooled)
    );

    const end = Effect.sync(() => {
      lease.ended = true;
    });

    yield* Scope.addFinalizer(platformScope, release);
    yield* Effect.addFinalizer(() => end);

    return pooled.runtime;
  });

  const restart = Effect.fnUntraced(function* (request: RuntimeRequest) {
    const { runtime, directory } = yield* Effect.fromOption(lease.pooled).pipe(Effect.orDie);

    if (lease.ended) yield* dispose(runtime);

    return yield* Effect.acquireRelease(
      Effect.sync(() => create({ ...request, directory })),
      dispose
    );
  });

  return (request: RuntimeRequest): Effect.Effect<Miniflare, never, Scope.Scope> =>
    Effect.suspend(() => {
      lease.starts += 1;

      return lease.starts === 1 ? startFirst(request) : restart(request);
    });
});

export const closeIdleRuntimes = Effect.suspend(() =>
  Effect.forEach(idle.splice(0), ({ pooled }) => discardRuntime(pooled), { discard: true })
);
