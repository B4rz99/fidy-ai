import { Option, Schema } from "effect";

export const settledRowsUrl = "https://fixture.invalid/settled-rows";

export const SettledRowsQuery = Schema.Struct({
  sql: Schema.String,
  params: Schema.Array(Schema.Union([Schema.String, Schema.Finite])),
});

const decodeQuery = Schema.decodeUnknownPromise(Schema.fromJsonString(SettledRowsQuery));

type Rows = ReadonlyArray<Record<string, SqlStorageValue>>;

type Waiter = Readonly<{
  query: typeof SettledRowsQuery.Type;
  resolve: (rows: Rows) => void;
  reject: (cause: unknown) => void;
}>;

export type SettledRows = Readonly<{
  answer: (request: Request) => Option.Option<Promise<Response>>;
  recheck: () => void;
}>;

export const makeSettledRows = (sql: SqlStorage): SettledRows => {
  const waiters = new Set<Waiter>();

  const settle = (waiter: Waiter): void => {
    try {
      const rows = sql.exec(waiter.query.sql, ...waiter.query.params).toArray();

      if (rows.length === 0) return;
      waiters.delete(waiter);
      waiter.resolve(rows);
    } catch (cause) {
      waiters.delete(waiter);
      waiter.reject(cause);
    }
  };

  const recheck = (): void => {
    for (const waiter of waiters) settle(waiter);
  };

  const answer = (request: Request): Option.Option<Promise<Response>> =>
    request.url === settledRowsUrl
      ? Option.some(
          request
            .text()
            .then(decodeQuery)
            .then((query) => {
              const { promise, resolve, reject } = Promise.withResolvers<Rows>();
              const waiter = { query, resolve, reject };
              waiters.add(waiter);
              settle(waiter);

              return promise;
            })
            .then((rows) => Response.json(rows))
        )
      : Option.none();

  return { answer, recheck };
};
