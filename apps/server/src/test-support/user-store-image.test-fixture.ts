export type UserStoreImageRows = Readonly<{
  table: string;
  columns: ReadonlyArray<string>;
  values: ReadonlyArray<ReadonlyArray<SqlStorageValue>>;
}>;

export type UserStoreImage = Readonly<{
  tables: ReadonlyArray<string>;
  rows: ReadonlyArray<UserStoreImageRows>;
  objects: ReadonlyArray<string>;
}>;

const migrationLedger = "CREATE TABLE IF NOT EXISTS store_migrations";

export const storeObjects =
  "SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> '__miniflare_do_name' ORDER BY rowid";

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

type Exec = SqlStorage["exec"];

const restore = (exec: Exec, image: UserStoreImage): void => {
  image.tables.forEach((statement) => exec(statement));
  image.rows.forEach(({ table, columns, values }) => {
    const insert = `INSERT INTO ${quoted(table)}(${columns.map(quoted).join(",")}) VALUES(${columns.map(() => "?").join(",")})`;
    values.forEach((row) => exec(insert, ...row));
  });
  image.objects.forEach((statement) => exec(statement));
};

export const imageUserStore = ({
  storage,
  image,
}: Readonly<{ storage: DurableObjectStorage; image: UserStoreImage }>): void => {
  const sql = storage.sql;
  const exec: Exec = sql.exec.bind(sql);

  Object.assign(sql, {
    exec: <Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: ReadonlyArray<SqlStorageValue>
    ): SqlStorageCursor<Row> => {
      if (query.startsWith(migrationLedger) && exec(storeObjects).toArray().length === 0) {
        restore(exec, image);
      }

      return exec<Row>(query, ...bindings);
    },
  });
};
