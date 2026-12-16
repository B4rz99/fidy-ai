import { Option, Predicate, Schema } from "effect";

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
  until: (query: typeof SettledRowsQuery.Type) => Promise<Rows>;
}>;

const observed = new WeakMap<SqlStorage, SettledRows>();

/** Resolves once `sql` returns rows in a Durable Object whose storage has a settled-rows observer. */
export const untilRows = (
  db: SqlStorage,
  sql: string,
  ...params: ReadonlyArray<string | number>
): Promise<Rows> => {
  const settled = observed.get(db);

  if (settled === undefined) {
    return Promise.reject(new Error("Durable Object storage has no settled-rows observer"));
  }

  return settled.until({ sql, params });
};

const missingTable = (cause: unknown): boolean =>
  Predicate.isError(cause) && cause.message.includes("no such table");

type Notified = Readonly<{ changed: () => void; enter: () => void; leave: () => void }>;

const observeWrites = (storage: DurableObjectStorage, notified: Notified): void => {
  const { sql } = storage;

  if (storage.sql !== sql) throw new Error("Durable Object storage must expose one SqlStorage");

  const exec = sql.exec.bind(sql),
    transaction = storage.transaction.bind(storage),
    transactionSync = storage.transactionSync.bind(storage);

  Object.assign(sql, {
    exec: (query: string, ...bindings: ReadonlyArray<unknown>) => {
      const cursor = exec(query, ...bindings);
      notified.changed();

      return cursor;
    },
  });
  Object.assign(storage, {
    transaction: <Value>(
      body: (txn: DurableObjectTransaction) => Promise<Value>
    ): Promise<Value> => {
      notified.enter();

      return transaction(body).finally(notified.leave);
    },
    transactionSync: <Value>(body: () => Value): Value => {
      notified.enter();

      try {
        return transactionSync(body);
      } finally {
        notified.leave();
      }
    },
  });
};

/**
 * Answers a settled-rows query once it returns rows. Every SQL statement and storage transaction
 * the Durable Object runs schedules a recheck, so writes made after a response, in an alarm, or in
 * `waitUntil` work wake waiters as well. Rechecks wait until open storage transactions finish so
 * waiters never observe uncommitted rows. Writes a test makes through Miniflare's
 * `unsafeGetDurableObjectStorage` run outside the Durable Object's JavaScript and cannot wake
 * waiters: a test makes those writes before it waits, or releases held work through a fetch.
 */
export const settledRowsOf = (storage: DurableObjectStorage): SettledRows => {
  const waiters = new Set<Waiter>();
  const query = storage.sql.exec.bind(storage.sql);
  let depth = 0;
  let scheduled = false;

  const settle = (waiter: Waiter): void => {
    try {
      const rows = query(waiter.query.sql, ...waiter.query.params).toArray();

      if (rows.length === 0) return;
      waiters.delete(waiter);
      waiter.resolve(rows);
    } catch (cause) {
      if (missingTable(cause)) return;
      waiters.delete(waiter);
      waiter.reject(cause);
    }
  };

  const recheck = (): void => {
    scheduled = false;

    if (depth > 0) return;

    for (const waiter of waiters) settle(waiter);
  };

  const changed = (): void => {
    if (scheduled || waiters.size === 0) return;
    scheduled = true;
    queueMicrotask(recheck);
  };

  observeWrites(storage, {
    changed,
    enter: () => {
      depth += 1;
    },
    leave: () => {
      depth -= 1;
      changed();
    },
  });

  const until = (decoded: typeof SettledRowsQuery.Type): Promise<Rows> => {
    const { promise, resolve, reject } = Promise.withResolvers<Rows>();
    const waiter = { query: decoded, resolve, reject };
    waiters.add(waiter);
    settle(waiter);

    return promise;
  };

  const answer = (request: Request): Option.Option<Promise<Response>> =>
    request.url === settledRowsUrl
      ? Option.some(
          request
            .text()
            .then(decodeQuery)
            .then(until)
            .then((rows) => Response.json(rows))
        )
      : Option.none();

  const settled = { answer, until };
  observed.set(storage.sql, settled);

  return settled;
};
