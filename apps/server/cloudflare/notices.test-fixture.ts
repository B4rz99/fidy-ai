import { Clock, Effect } from "effect";
import { native } from "./user-store.test-fixture";

const dayMs = 86_400_000;

type NoticeStore = Readonly<{
  exec<Row extends Record<string, SqlStorageValue> = Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlStorageValue[]
  ): Promise<Array<Row>>;
}>;

type DueInput = Readonly<{
  store: NoticeStore;
  user: string;
  kind: string;
}>;

const dueUpdate = Effect.fnUntraced(function* (
  input: DueInput & Partial<Readonly<{ naturalKey: string }>>
) {
  const { store, user, kind, naturalKey } = input;
  const now = yield* Clock.currentTimeMillis;

  if (naturalKey === undefined) {
    yield* native(() =>
      store.exec(
        "UPDATE notices SET not_before_ms=?,due_ms=? WHERE user_id=? AND kind=?",
        now - 1,
        now - 1,
        user,
        kind
      )
    );
  } else {
    yield* native(() =>
      store.exec(
        "UPDATE notices SET not_before_ms=?,due_ms=? WHERE user_id=? AND kind=? AND natural_key=?",
        now - 1,
        now - 1,
        user,
        kind,
        naturalKey
      )
    );
  }
});

export const makeNoticeDue = dueUpdate;

export const stageTrialPeriodEnding = Effect.fn(function* (
  store: NoticeStore,
  user: string,
  trialEndsAt: number
) {
  const now = yield* Clock.currentTimeMillis;

  yield* native(() =>
    store.exec(
      "INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      "10000000-0000-4000-8000-0000000000e1",
      user,
      "TrialPeriodEnding",
      String(trialEndsAt),
      '{"_tag":"TrialPeriodEnding","trialEndsAt":' + String(trialEndsAt) + "}",
      "10000000-0000-4000-8000-0000000000e2",
      now,
      trialEndsAt - dayMs,
      trialEndsAt,
      trialEndsAt,
      trialEndsAt - dayMs
    )
  );
});

export const failNextSenderNoticeStaging = Effect.fn(function* (store: NoticeStore) {
  yield* native(() =>
    store.exec(
      "CREATE TRIGGER fail_sender_notice BEFORE INSERT ON notices WHEN NEW.kind='SupportedSendersChanged' BEGIN SELECT RAISE(ABORT,'injected staging failure'); END"
    )
  );
});

export const clearSenderNoticeStagingFailure = Effect.fn(function* (store: NoticeStore) {
  yield* native(() => store.exec("DROP TRIGGER fail_sender_notice"));
});
