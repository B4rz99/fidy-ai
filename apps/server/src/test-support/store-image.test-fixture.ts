import { type Effect, Schema } from "effect";

const StoredStatement = Schema.Struct({
  sql: Schema.String,
  bindings: Schema.Array(Schema.Union([Schema.String, Schema.Finite, Schema.Null])),
});

export type StoredStatement = typeof StoredStatement.Type;

const StoreImage = StoredStatement.pipe(Schema.Array, Schema.fromJsonString);

export const encodeStoreImage = (
  statements: typeof StoreImage.Type
): Effect.Effect<string, Schema.SchemaError> => Schema.encodeEffect(StoreImage)(statements);

const decodeStoreImage = Schema.decodeSync(StoreImage);

export type StoreImageEnvironment = Readonly<{}> | Readonly<{ FIXTURE_USER_STORE_IMAGE: string }>;

export const applicationObjects =
  "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT IN ('__miniflare_do_name','store_migration_attempts') ORDER BY rowid";

const migrationStart = "CREATE TABLE IF NOT EXISTS store_migrations(";

export const migrateFromImage = ({
  state,
  env,
}: Readonly<{ state: DurableObjectState; env: StoreImageEnvironment }>): DurableObjectState => {
  if (!("FIXTURE_USER_STORE_IMAGE" in env)) return state;

  const { sql } = state.storage;
  const exec = sql.exec.bind(sql);

  Object.assign(sql, {
    exec: (query: string, ...bindings: ReadonlyArray<unknown>) => {
      if (query.startsWith(migrationStart) && exec(applicationObjects).toArray().length === 0) {
        for (const statement of decodeStoreImage(env.FIXTURE_USER_STORE_IMAGE)) {
          exec(statement.sql, ...statement.bindings);
        }
      }

      return exec(query, ...bindings);
    },
  });

  return state;
};
