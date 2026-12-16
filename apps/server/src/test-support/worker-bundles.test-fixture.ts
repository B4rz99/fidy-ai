import { NodeFileSystem } from "@effect/platform-node";
import { Cache, Config, Effect, FileSystem, Option, Schema } from "effect";
import type { TestProject } from "vitest/node";
import { localMiniflare } from "./local-runtime";
import { storeObjects } from "./user-store-image.test-fixture";

export type WorkerBuild = Readonly<{ module: string; external: ReadonlyArray<string> }>;

const fixtureExternal = ["cloudflare:workers", "node:*"];

const storeExternal = ["cloudflare:workers"];

const fixtureModules = [
  "./workers/public-worker.ts",
  "./test-support/settled-worker.test-fixture.ts",
  "./test-support/financial-client.test-fixture.ts",
  "./subscription/wompi-cancellation.test-fixture.ts",
  "./ingestion/private-email.test-fixture.ts",
  "./directory/oidc.test-fixture.ts",
  "./agent/provider.test-fixture.ts",
  "./maintenance/watchdog.test-fixture.ts",
  "./core-http/lost-read.test-fixture.ts",
  "./agent/hosted-alarm.test-fixture.ts",
  "./maintenance/native-monitor.test-fixture.ts",
  "./maintenance/native-fleet.test-fixture.ts",
  "./transactions/addressed-read.test-fixture.ts",
  "./erasure-store/case-alarm.test-fixture.ts",
  "./test-support/user-clock.test-fixture.ts",
  "./test-support/capacity-worker.test-fixture.ts",
  "./test-support/erasure-worker.test-fixture.ts",
  "./test-support/login-email-worker.test-fixture.ts",
  "./test-support/connection-worker.test-fixture.ts",
  "./subscription/cancellation-recovery.test-fixture.ts",
];

const storeModules = [
  "./runtime/store-migrations.test-fixture.ts",
  "./runtime/sqlite/capacity.test-fixture.ts",
  "./queue/recovery-worker.fixture.ts",
  "./subscription/pricing.test-fixture.ts",
];

const imageSeamModule = "./test-support/user-store-image.test-fixture.ts";

const standaloneModules = [
  imageSeamModule,
  "./documents/durable-parser-proof-worker.ts",
  "./documents/document-parsing-worker.ts",
];

export const nativeWorkerBuilds: ReadonlyArray<WorkerBuild> = [
  ...fixtureModules.map((module) => ({ module, external: fixtureExternal })),
  ...storeModules.map((module) => ({ module, external: storeExternal })),
  ...standaloneModules.map((module) => ({ module, external: [] })),
];

export const fixtureWorker = (module: string): WorkerBuild => ({
  module,
  external: fixtureExternal,
});

export const storeWorker = (module: string): WorkerBuild => ({ module, external: storeExternal });

export const standaloneWorker = (module: string): WorkerBuild => ({ module, external: [] });

export const bundlesVariable = "FIDY_NATIVE_WORKER_BUNDLES";

const sourceRoot = new URL("../", import.meta.url);

const bundleName = (build: WorkerBuild): string =>
  `${build.module}|${build.external.join(",")}`.replaceAll(/[^\w.-]+/gu, "_") + ".mjs";

const WorkerBuildKey = Schema.fromJsonString(
  Schema.Struct({ module: Schema.String, external: Schema.Array(Schema.String) })
);

const buildWorker = Effect.fnUntraced(function* (build: WorkerBuild) {
  const result = yield* Effect.tryPromise(() =>
    Bun.build({
      entrypoints: [new URL(build.module, sourceRoot).pathname],
      target: "browser",
      external: [...build.external],
    })
  ).pipe(Effect.orDie);

  const output = result.outputs[0];

  if (!result.success || output === undefined) {
    return yield* Effect.die(new Error(`Native Worker build failed: ${build.module}`));
  }

  return yield* Effect.tryPromise(() => output.text()).pipe(Effect.orDie);
});

const prebuiltWorker = Effect.fnUntraced(function* (directory: string, build: WorkerBuild) {
  const bundle = Bun.file(`${directory}/${bundleName(build)}`);

  if (!(yield* Effect.tryPromise(() => bundle.exists()).pipe(Effect.orDie))) {
    return yield* Effect.die(
      new Error(`Worker ${build.module} was not prebuilt; add it to nativeWorkerBuilds`)
    );
  }

  return yield* Effect.tryPromise(() => bundle.text()).pipe(Effect.orDie);
});

const workerBundleCapacity = 64;

const workerBundles = Effect.runSync(
  Cache.make({
    capacity: workerBundleCapacity,
    lookup: Effect.fnUntraced(function* (key: string) {
      const build = yield* Schema.decodeEffect(WorkerBuildKey)(key).pipe(Effect.orDie);

      const directory = yield* Config.String(bundlesVariable).pipe(
        Config.withDefault(""),
        Effect.orDie
      );

      return directory === "" ? yield* buildWorker(build) : yield* prebuiltWorker(directory, build);
    }),
  })
);

export const workerSource = (build: WorkerBuild): Effect.Effect<string> =>
  Schema.encodeEffect(WorkerBuildKey)(build).pipe(
    Effect.orDie,
    Effect.flatMap((key) => Cache.get(workerBundles, key))
  );

const imageName = "user-store-image.json";

const SqlValue = Schema.Union([Schema.String, Schema.Finite, Schema.Null]);

const StoreObject = Schema.Struct({ type: Schema.String, name: Schema.String, sql: Schema.String });

const StoreRow = Schema.Record(Schema.String, SqlValue);

const ImageRows = Schema.Struct({
  table: Schema.String,
  columns: Schema.Array(Schema.String),
  values: SqlValue.pipe(Schema.Array, Schema.Array),
});

const UserStoreImageJson = Schema.fromJsonString(
  Schema.Struct({
    tables: Schema.Array(Schema.String),
    rows: Schema.Array(ImageRows),
    objects: Schema.Array(Schema.String),
  })
);

const imagedStore = "image";

const promised = <Value>(run: () => Promise<Value>): Effect.Effect<Value> =>
  Effect.tryPromise(run).pipe(Effect.orDie);

const migratedUserStore = Effect.fnUntraced(function* (directory: string) {
  const contents = yield* prebuiltWorker(
    directory,
    storeWorker("./runtime/store-migrations.test-fixture.ts")
  );

  const runtime = yield* Effect.acquireRelease(
    Effect.sync(() =>
      localMiniflare({
        unsafeInspectDurableObjects: true,
        workers: [
          {
            config: {
              type: "worker",
              name: "schema",
              compatibilityDate: "2026-09-08",
              exports: {
                MigrationProbe: { type: "durable-object", storage: "sqlite" },
                MigrationRelease: { type: "durable-object", storage: "sqlite" },
              },
              env: {
                PROBE: { type: "durable-object", worker: "schema", exportName: "MigrationProbe" },
                RELEASES: {
                  type: "durable-object",
                  worker: "schema",
                  exportName: "MigrationRelease",
                },
              },
              manifest: {
                mainModule: "index.mjs",
                modules: {
                  "index.mjs": { type: "esm", contents: contents + "\nexport default {};" },
                },
              },
            },
          },
        ],
      })
    ),
    (instance) => promised(() => instance.dispose())
  );

  const releases = yield* promised(() => runtime.getDurableObjectNamespace("RELEASES"));
  yield* promised(() =>
    releases.getByName("release").fetch("https://release.invalid/", {
      method: "PUT",
      body: JSON.stringify({ mode: "userCurrent", release: "user-store-image", now: 1000 }),
    })
  );
  const namespace = yield* promised(() => runtime.getDurableObjectNamespace("PROBE"));

  const opened = yield* promised(() =>
    namespace.getByName(imagedStore).fetch("https://schema.test/read")
  );

  if (!opened.ok) return yield* Effect.die(new Error("The UserStore image did not migrate"));

  return yield* promised(() =>
    runtime.unsafeGetDurableObjectStorage("schema", "MigrationProbe", { name: imagedStore })
  );
});

const tableRows = (
  table: string,
  records: ReadonlyArray<typeof StoreRow.Type>
): typeof ImageRows.Type => ({
  table,
  columns: Object.keys(records[0] ?? {}),
  values: records.map(Object.values),
});

const captureUserStoreImage = Effect.fnUntraced(function* (directory: string) {
  const storage = yield* migratedUserStore(directory);

  const read = (query: string): Effect.Effect<ReadonlyArray<unknown>> =>
    promised(() => storage.exec(query));

  const objects = yield* Schema.decodeUnknownEffect(Schema.Array(StoreObject))(
    yield* read(storeObjects)
  ).pipe(Effect.orDie);

  const tables = objects.filter(
    (object) => object.type === "table" && object.name !== "store_migration_attempts"
  );

  const rows = yield* Effect.forEach(tables, ({ name }) =>
    read(`SELECT * FROM "${name}"`).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(StoreRow))),
      Effect.orDie,
      Effect.map((records) => tableRows(name, records))
    )
  );

  const image: typeof UserStoreImageJson.Type = {
    tables: objects.filter((object) => object.type === "table").map((object) => object.sql),
    rows: rows.filter((table) => table.values.length > 0),
    objects: objects.filter((object) => object.type !== "table").map((object) => object.sql),
  };

  return yield* Schema.encodeEffect(UserStoreImageJson)(image).pipe(Effect.orDie);
});

const publishedImage = Effect.gen(function* () {
  const directory = yield* Config.String(bundlesVariable).pipe(Config.withDefault(""));

  if (directory === "") return Option.none<string>();

  return Option.some(yield* Effect.tryPromise(() => Bun.file(`${directory}/${imageName}`).text()));
}).pipe(Effect.orDie, Effect.cached, Effect.runSync);

type EsmModule = Readonly<{ type: "esm"; contents: string }>;

export type WorkerManifest = Readonly<{
  mainModule: string;
  modules: Readonly<Record<string, EsmModule>>;
}>;

const exportedNames = (contents: string): ReadonlyArray<string> =>
  (/export\s*\{([^}]*)\}\s*;?\s*$/u.exec(contents)?.[1] ?? "")
    .split(",")
    .map(
      (part) =>
        part
          .trim()
          .split(/\s+as\s+/u)
          .at(-1) ?? ""
    )
    .filter((name) => name.length > 0);

const imagedEntryLines = [
  'import { imageUserStore } from "./user-store-image.mjs";',
  'import image from "./user-store-image-data.mjs";',
  'import * as fixture from "./fixture.mjs";',
  'export * from "./fixture.mjs";',
];

const imagedClass = (name: string): string =>
  [
    `export class ${name} extends fixture.${name} {`,
    "  constructor(state, env) {",
    "    imageUserStore({ storage: state.storage, image });",
    "    super(state, env);",
    "  }",
    "}",
  ].join("\n");

const fixtureDefault = 'export { default } from "./fixture.mjs";';

const imagedEntry = (exported: ReadonlyArray<string>, imaged: ReadonlyArray<string>): string =>
  [
    ...imagedEntryLines,
    ...imaged.map(imagedClass),
    ...exported.flatMap((name) => (name === "default" ? [fixtureDefault] : [])),
  ].join("\n");

export const fixtureManifest = Effect.fn(function* (
  contents: string,
  stores: ReadonlyArray<string> = ["UserStore"]
) {
  const image = yield* publishedImage;
  const exported = exportedNames(contents);
  const imaged = stores.filter((name) => exported.includes(name));

  if (Option.isNone(image) || imaged.length === 0) {
    const plain: WorkerManifest = {
      mainModule: "index.mjs",
      modules: { "index.mjs": { type: "esm", contents } },
    };

    return plain;
  }

  const manifest: WorkerManifest = {
    mainModule: "index.mjs",
    modules: {
      "index.mjs": { type: "esm", contents: imagedEntry(exported, imaged) },
      "fixture.mjs": { type: "esm", contents },
      "user-store-image.mjs": {
        type: "esm",
        contents: yield* workerSource(standaloneWorker(imageSeamModule)),
      },
      "user-store-image-data.mjs": { type: "esm", contents: `export default ${image.value};` },
    },
  };

  return manifest;
});

const workerBuildConcurrency = 4;

const prebuildWorkers = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { recursive: true });

  yield* Effect.forEach(
    nativeWorkerBuilds,
    (build) =>
      buildWorker(build).pipe(
        Effect.flatMap((contents) =>
          fs.writeFileString(`${directory}/${bundleName(build)}`, contents)
        )
      ),
    { concurrency: workerBuildConcurrency, discard: true }
  );

  const image = yield* Effect.scoped(captureUserStoreImage(directory));
  yield* fs.writeFileString(`${directory}/${imageName}`, image);
});

const removeWorkers = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(directory, { recursive: true, force: true });
});

export const setup = (project: TestProject): Promise<() => Promise<void>> => {
  const configured = Schema.decodeUnknownOption(Schema.String)(project.config.env[bundlesVariable]);

  if (Option.isNone(configured)) {
    return Promise.reject(new Error(`The Cloudflare test config must set ${bundlesVariable}`));
  }

  const directory = configured.value;

  return Effect.runPromise(
    prebuildWorkers(directory).pipe(Effect.provide(NodeFileSystem.layer))
  ).then(
    () => () =>
      Effect.runPromise(removeWorkers(directory).pipe(Effect.provide(NodeFileSystem.layer)))
  );
};
