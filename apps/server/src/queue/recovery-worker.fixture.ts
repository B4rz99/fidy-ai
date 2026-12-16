import { DurableObject } from "cloudflare:workers";
import { Clock, Effect, Option, Schema } from "effect";
import { settledRowsOf } from "~/test-support/settled-rows.test-fixture";
import { coreQueue } from "./queue-runtime";
import { cloudflareWorkerTelemetry } from "~/runtime/telemetry/telemetry";

const runCoreQueue =
  (
    telemetry: Parameters<typeof coreQueue>[0]
  ): ((...args: Parameters<ReturnType<typeof coreQueue>>) => Promise<void>) =>
  (...args) =>
    Effect.runPromise(coreQueue(telemetry)(...args));

const user = "10000000-0000-4000-8000-000000000001";

type Environment = Readonly<{ OWNER: DurableObjectNamespace<QueueRecorder>; WORK: Queue }>;

const availableStatus = 200,
  missingStatus = 404;

const Work = Schema.Struct({
  version: Schema.Literal(1),
  userId: Schema.String,
  submissionId: Schema.String,
});

const unavailable = (): Promise<never> =>
  Promise.reject(new Error("Synthetic unavailable Workflow"));

const instance = (id: string): WorkflowInstance => ({
  id,
  pause: unavailable,
  resume: unavailable,
  terminate: unavailable,
  restart: unavailable,
  delete: unavailable,
  sendEvent: unavailable,
  subscribe: unavailable,
  status: () => Promise.resolve({ status: "running" }),
});

export class QueueRecorder extends DurableObject {
  private readonly settledRows = settledRowsOf(this.ctx.storage);
  offerable(now: number): (typeof Work.Type)[] {
    const sql = this.ctx.storage.sql;

    const rows = sql
      .exec(
        "UPDATE statement_submissions SET queued_at_ms=coalesce(queued_at_ms,?) WHERE status IN ('queued','processing') AND retention_expires_at_ms>? RETURNING 1 AS version,user_id AS userId,id AS submissionId",
        now,
        now
      )
      .toArray();

    return rows.map((row) => Schema.decodeUnknownSync(Work)(row));
  }
  record(id: string, attempt: number, dead: boolean): void {
    this.ctx.storage.sql.exec(
      dead ? "INSERT INTO dead_letters VALUES(?,?)" : "INSERT INTO deliveries VALUES(?,?)",
      id,
      attempt
    );
  }
  create(id: string, now: number): void {
    const sql = this.ctx.storage.sql;

    if (sql.exec("SELECT 1 FROM blocked WHERE id=?", id).toArray().length > 0) {
      throw Error("Synthetic provider outage");
    }

    sql.exec("INSERT INTO handoffs(id,completed_at_ms) VALUES(?,?)", id, now);
  }
  exists(id: string): boolean {
    return (
      this.ctx.storage.sql.exec("SELECT 1 FROM handoffs WHERE id=?", id).toArray().length === 1
    );
  }
  override fetch(request: Request): Promise<Response> {
    const settled = this.settledRows.answer(request);

    if (Option.isSome(settled)) return settled.value;

    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const work = yield* Schema.decodeUnknownEffect(Work)(
          yield* Effect.tryPromise(() => request.json())
        );

        const now = yield* Clock.currentTimeMillis;

        const found = this.ctx.storage.sql
          .exec(
            "SELECT 1 FROM statement_submissions WHERE id=? AND user_id=? AND status IN('queued','processing') AND retention_expires_at_ms>?",
            work.submissionId,
            work.userId,
            now
          )
          .toArray();

        return new Response(null, { status: found.length === 1 ? availableStatus : missingStatus });
      })
    );
  }
}

const workflow = (owner: DurableObjectStub<QueueRecorder>): Workflow => ({
  create: (options) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const id = options?.id;

        if (id === undefined) throw Error("Missing identity");
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.tryPromise(() => owner.create(id, now));

        return instance(id);
      })
    ),
  get: (id) =>
    owner.exists(id).then((exists) => {
      if (!exists) throw Error("Workflow does not exist");

      return instance(id);
    }),
  createBatch: unavailable,
  deleteBatch: unavailable,
});

const consume = runCoreQueue(cloudflareWorkerTelemetry);

export default {
  fetch: (_req: Request, env: Environment): Promise<Response> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const work = yield* Effect.tryPromise(() => env.OWNER.getByName(user).offerable(now));
        const maximumOfferBatch = 100;

        const batches = Array.from(
          { length: Math.ceil(work.length / maximumOfferBatch) },
          (_, index) =>
            work
              .slice(index * maximumOfferBatch, (index + 1) * maximumOfferBatch)
              .map((body) => ({ body }))
        );

        yield* Effect.forEach(
          batches,
          (messages) => Effect.tryPromise(() => env.WORK.sendBatch(messages)),
          {
            discard: true,
          }
        );

        return new Response(null, { status: 202 });
      })
    ),
  queue: (batch: MessageBatch<unknown>, env: Environment): Promise<void> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const dead = batch.queue === "recovery-dead",
          owner = env.OWNER.getByName(user);

        yield* Effect.forEach(
          batch.messages,
          Effect.fnUntraced(function* (message) {
            const work = yield* Schema.decodeUnknownEffect(Work)(message.body);
            yield* Effect.tryPromise(() => owner.record(work.submissionId, message.attempts, dead));
          }),
          { discard: true }
        );

        if (dead) {
          batch.ackAll();

          return;
        }

        yield* Effect.tryPromise(() =>
          consume(batch, {
            RELEASE_GIT_SHA: "synthetic-proof",
            USER_STORE: env.OWNER,
            STATEMENT_EXTRACTION_WORKFLOW: workflow(owner),
          })
        );
      })
    ),
};
