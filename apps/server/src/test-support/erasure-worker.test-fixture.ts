import { Effect, Option } from "effect";
import { recoverLocalRecurringSeries } from "~/recurring/recurring";
import { createStoreRuntime } from "~/runtime/sqlite/sqlite";
import {
  Directory as NativeDirectory,
  UserStore as NativeUser,
} from "./settled-worker.test-fixture";
import { Erasure as NativeErasure } from "~/erasure-store/case-alarm.test-fixture";

export { default } from "./settled-worker.test-fixture";

export * from "./settled-worker.test-fixture";

type UserEnvironment = ConstructorParameters<typeof NativeUser>[1];

const marker = "private-fixture";

type HoldKey = "hold-sample" | "fixture-hold";

const releases = new WeakMap<DurableObjectStorage, Map<HoldKey, PromiseWithResolvers<void>>>();

const releaseOf = (storage: DurableObjectStorage, key: HoldKey): PromiseWithResolvers<void> => {
  const held = releases.get(storage) ?? new Map<HoldKey, PromiseWithResolvers<void>>();
  releases.set(storage, held);
  const existing = held.get(key);

  if (existing !== undefined) return existing;
  const created = Promise.withResolvers<void>();
  held.set(key, created);

  return created;
};

const hold = (storage: DurableObjectStorage, key: HoldKey): void => {
  releases.get(storage)?.delete(key);
  releaseOf(storage, key);
};

const release = (storage: DurableObjectStorage, key: HoldKey): void => {
  releaseOf(storage, key).resolve();
};

const heldPut =
  (bucket: R2Bucket, storage: DurableObjectStorage): R2Bucket["put"] =>
  (...args) => {
    const key: HoldKey = args[0].startsWith("samples/") ? "hold-sample" : "fixture-hold";

    return storage
      .get<boolean>(key)
      .then((held) => (held === true ? releaseOf(storage, key).promise : undefined))
      .then(() => bucket.put(...args));
  };

const heldBucket = (bucket: R2Bucket, storage: DurableObjectStorage): R2Bucket => ({
  head: bucket.head.bind(bucket),
  get: bucket.get.bind(bucket),
  put: heldPut(bucket, storage),
  createMultipartUpload: bucket.createMultipartUpload.bind(bucket),
  resumeMultipartUpload: bucket.resumeMultipartUpload.bind(bucket),
  delete: bucket.delete.bind(bucket),
  list: bucket.list.bind(bucket),
});

const alarmed = 204;

const alarmFailed = 503;

const evaluationUnfinished = 508;

const evaluationSteps = 30;

const evaluatedAt = (storage: DurableObjectStorage, revision: number): boolean =>
  storage.sql
    .exec(
      "SELECT 1 FROM recurring_evaluation_records WHERE kind='progress' AND phase='complete' AND evaluated_revision=?",
      revision
    )
    .toArray().length > 0;

export class UserStore extends NativeUser {
  private alarmAt(instant: Option.Option<string>): Promise<number> {
    const original = Date.now;

    if (Option.isSome(instant)) Date.now = (): number => Number(instant.value);

    return super
      .alarm()
      .then(
        () => alarmed,
        () => alarmFailed
      )
      .finally(() => {
        Date.now = original;
      });
  }
  private readonly recurring;
  private evaluateUntil(instant: Option.Option<string>, revision: number): Promise<number> {
    const original = Date.now;
    const current = Option.match(instant, { onNone: original, onSome: Number });
    const storage = this.ctx.storage;
    const users = this.env.USER_STORE;

    const owns = (user: string): boolean => this.ctx.id.equals(users.idFromName(user));

    Date.now = (): number => current;

    return this.recurring
      .runPromise(
        recoverLocalRecurringSeries(current, storage, owns).pipe(
          Effect.map(() => evaluatedAt(storage, revision)),
          Effect.repeat({ until: (done) => done, times: revision + evaluationSteps }),
          Effect.map((done) => (done ? alarmed : evaluationUnfinished)),
          Effect.catchCause(() => Effect.succeed(alarmFailed))
        )
      )
      .finally(() => {
        Date.now = original;
      });
  }

  constructor(state: DurableObjectState, env: UserEnvironment) {
    super(state, {
      ...env,
      EMAIL_BUCKET: heldBucket(env.EMAIL_BUCKET, state.storage),
      SAMPLE_BUCKET: heldBucket(env.SAMPLE_BUCKET, state.storage),
    });
    this.recurring = createStoreRuntime({
      storage: state.storage,
      owner: "user",
      ceilingBytes: env.SQLITE_STORE_CAPACITY_BYTES,
    });
  }
  override fetch(request: Request): Promise<Response> {
    const store = this.ctx.storage;

    switch (request.url) {
      case "https://fixture.invalid/user-alarm":
        return this.alarmAt(Option.fromNullOr(request.headers.get("fixture-clock"))).then(
          (status) => new Response(null, { status })
        );
      case "https://fixture.invalid/user-recurring-until-evaluated":
        return this.evaluateUntil(
          Option.fromNullOr(request.headers.get("fixture-clock")),
          Number(request.headers.get("fixture-revision"))
        ).then((status) => new Response(null, { status }));

      case "https://fixture.invalid/hold-sample":
        hold(store, "hold-sample");

        return store.put("hold-sample", true).then(() => new Response(null, { status: 204 }));
      case "https://fixture.invalid/release-sample":
        return store.delete("hold-sample").then(() => {
          release(store, "hold-sample");

          return new Response(null, { status: 204 });
        });
      case "https://fixture.invalid/hold-original":
        hold(store, "fixture-hold");

        return store
          .put({ "fixture-hold": true, [marker]: "synthetic private value" })
          .then(() => new Response(null, { status: 204 }));
      case "https://fixture.invalid/release-original":
        return store.delete("fixture-hold").then(() => {
          release(store, "fixture-hold");

          return new Response(null, { status: 204 });
        });
      case "https://fixture.invalid/storage":
        return Promise.all([store.list({ limit: 4 }), store.getAlarm()]).then(([keys, alarm]) =>
          Response.json({ keys: keys.size, alarm })
        );
      default:
        return super.fetch(request);
    }
  }
}

export class Erasure extends NativeErasure {
  override fetch(request: Request): Promise<Response> {
    const instant = request.headers.get("fixture-erasure-clock");

    if (instant === null) return super.fetch(request);
    const original = Date.now;
    Date.now = (): number => Number(instant);

    return (
      request.url === "https://fixture.invalid/case-alarm"
        ? super.alarm().then(() => new Response(null, { status: 204 }))
        : super.fetch(request)
    ).finally(() => {
      Date.now = original;
    });
  }
}

export class Directory extends NativeDirectory {
  override fetch(request: Request): Promise<Response> {
    const instant = request.headers.get("fixture-erasure-clock");

    if (instant === null) return super.fetch(request);
    const original = Date.now;
    Date.now = (): number => Number(instant);

    return (
      request.url === "https://fixture.invalid/directory-alarm"
        ? super.alarm().then(() => new Response(null, { status: 204 }))
        : super.fetch(request)
    ).finally(() => {
      Date.now = original;
    });
  }
}
