import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Layer, ManagedRuntime, Schema } from "effect";
import { closeIdleRuntimes } from "./runtime-pool";
import {
  type StoredStatement,
  applicationObjects,
  encodeStoreImage,
} from "./store-image.test-fixture";
import { native, nativeUserPlatform, userStoreImageVariable } from "./user-store.test-fixture";

const StoredObjects = Schema.Array(
  Schema.Struct({ type: Schema.String, name: Schema.String, sql: Schema.String })
);

const StoredRows = Schema.Array(
  Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite, Schema.Null]))
);

const insertion =
  (table: string) =>
  (row: (typeof StoredRows.Type)[number]): StoredStatement => {
    const bindings = Object.values(row);

    return {
      sql: `INSERT INTO "${table}" VALUES(${bindings.map(() => "?").join(",")})`,
      bindings,
    };
  };

const definition = ({ sql }: (typeof StoredObjects.Type)[number]): StoredStatement => ({
  sql,
  bindings: [],
});

const captureStoreImage = Effect.gen(function* () {
  const runtime = yield* (yield* nativeUserPlatform)();

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: "store-image" })
  );

  const query = (sql: string): ReturnType<typeof store.exec> => store.exec(sql);

  const objects = yield* Schema.decodeUnknownEffect(StoredObjects)(
    yield* native(() => query(applicationObjects))
  );

  const tables = objects.filter(({ type }) => type === "table");

  const insertions = yield* Effect.forEach(
    tables,
    Effect.fnUntraced(function* ({ name }) {
      const rows = yield* native(() => query(`SELECT * FROM "${name}"`));

      return (yield* Schema.decodeUnknownEffect(StoredRows)(rows)).map(insertion(name));
    })
  );

  return yield* encodeStoreImage([
    ...tables.map(definition),
    ...insertions.flat(),
    ...objects.filter(({ type }) => type !== "table").map(definition),
  ]);
}).pipe(Effect.scoped);

const installStoreImage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fidy-store-image-" });
  const path = `${directory}/user-store.json`;
  yield* fs.writeFileString(path, yield* captureStoreImage);
  yield* closeIdleRuntimes;
  process.env[userStoreImageVariable] = path;
  process.env.TMPDIR = directory;
});

const storeImage = ManagedRuntime.make(
  installStoreImage.pipe(Layer.effectDiscard, Layer.provide(NodeFileSystem.layer))
);

export const setup = (): Promise<void> => storeImage.runPromise(Effect.void);

export const teardown = (): Promise<void> => storeImage.dispose();
