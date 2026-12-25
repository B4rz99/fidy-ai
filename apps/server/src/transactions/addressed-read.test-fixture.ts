import { Option } from "effect";
import { UserStore as ProductionUserStore } from "~/test-support/settled-worker.test-fixture";
import { presentationQuery } from "~/transactions/internal/transaction-history";

export { default } from "~/test-support/settled-worker.test-fixture";

export * from "~/test-support/settled-worker.test-fixture";

const recordRowsRead = (sql: SqlStorage): (() => number) => {
  const exec = sql.exec.bind(sql);
  const cursors: Array<Readonly<{ rowsRead: number }>> = [];
  Object.assign(sql, {
    exec: (query: string, ...bindings: ReadonlyArray<unknown>) => {
      const cursor = exec(query, ...bindings);
      cursors.push(cursor);

      return cursor;
    },
  });

  return () => cursors.splice(0).reduce((total, cursor) => total + cursor.rowsRead, 0);
};

export class UserStore extends ProductionUserStore {
  private readonly takeRowsRead = recordRowsRead(this.ctx.storage.sql);

  override fetch(request: Request): Promise<Response> {
    if (request.url === "https://fixture.invalid/rows-read") {
      return Promise.resolve(Response.json(this.takeRowsRead()));
    }

    if (request.url === "https://fixture.invalid/user-alarm") {
      return super.alarm().then(() => new Response(null, { status: 204 }));
    }

    if (request.url !== "https://fixture.invalid/addressed-cost") return super.fetch(request);
    const userId = this.ctx.storage.sql.exec<{ id: string }>("SELECT id FROM users").one().id;

    const query = presentationQuery({
      userId,
      id: "20000000-0000-4000-8000-000000000002",
      authority: Option.none(),
    });

    const cursor = this.ctx.storage.sql.exec(query.sql, ...query.bindings);
    const records = cursor.toArray().length;

    return Promise.resolve(Response.json({ records, rowsRead: cursor.rowsRead }));
  }
}
