import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice, type NoticeAdmission } from "../../../src/core/notices/contract";
import {
  NoticeFreshnessDependency,
  decideNoticeAdmission,
  noticePolicy,
  scheduleNotice,
} from "../../../src/core/notices/operations";
import { StoreAlarm } from "../../runtime/sqlite/contract";
import { newId } from "../../secret-material/operations";

const StagedTimes = Schema.Array(Schema.Struct({ staged_ms: Schema.Int }));

type DependencyColumns = Readonly<{
  kind: "Independent" | "ProviderLink" | "TrialPeriod" | "OAuthConnection";
  connectionId: Option.Option<string>;
  trialEndsAt: Option.Option<number>;
  expiresAt: Option.Option<number>;
}>;

const independent: DependencyColumns = {
  kind: "Independent",
  connectionId: Option.none(),
  trialEndsAt: Option.none(),
  expiresAt: Option.none(),
};

const dependencyColumns = (dependency: NoticeFreshnessDependency): DependencyColumns =>
  NoticeFreshnessDependency.$match(dependency, {
    Independent: (): DependencyColumns => independent,
    ProviderLink: ({ trialEndsAt }): DependencyColumns => ({
      kind: "ProviderLink",
      connectionId: Option.none(),
      trialEndsAt: Option.some(trialEndsAt),
      expiresAt: Option.none(),
    }),
    TrialPeriod: ({ trialEndsAt }): DependencyColumns => ({
      kind: "TrialPeriod",
      connectionId: Option.none(),
      trialEndsAt: Option.some(trialEndsAt),
      expiresAt: Option.none(),
    }),
    OAuthConnection: ({ connectionId, expiresAt }): DependencyColumns => ({
      kind: "OAuthConnection",
      connectionId: Option.some(connectionId),
      trialEndsAt: Option.none(),
      expiresAt: Option.some(expiresAt),
    }),
  });

const admission = Effect.fn(function* (user: UserId, notice: Notice, now: number) {
  const sql = yield* SqliteClient;
  const { naturalKey } = scheduleNotice({ notice, stagedAt: now });

  const [repeated] =
    yield* sql`SELECT 1 FROM notices WHERE user_id=${user} AND kind=${notice._tag} AND natural_key=${naturalKey}`;

  const staged = yield* Schema.decodeUnknownEffect(StagedTimes)(
    yield* sql`SELECT staged_ms FROM notices WHERE user_id=${user} AND kind=${notice._tag}`
  );

  return decideNoticeAdmission({
    notice,
    now,
    repeated: repeated !== undefined,
    staged: staged.map((row) => row.staged_ms),
  });
});

export const previewNoticeAdmission = Effect.fn(function* (user: UserId, notice: Notice) {
  return yield* admission(user, notice, yield* Clock.currentTimeMillis);
});

export const stageNotice = Effect.fn(function* (user: UserId, notice: Notice) {
  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const decided = yield* admission(user, notice, now);

      if (decided !== "staged") return decided;
      const schedule = scheduleNotice({ notice, stagedAt: now });
      const due = Math.max(now, schedule.notBefore);
      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Notice))(notice);

      const dependency = dependencyColumns(noticePolicy(notice).wantedWhile);

      const inserted =
        yield* sql`INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,dependency_kind,dependency_connection_id,dependency_trial_ends_ms,dependency_expires_ms,agent_visible)
        VALUES(${newId()},${user},${notice._tag},${schedule.naturalKey},${encoded},${newId()},${now},${schedule.notBefore},${schedule.expiresAt},${schedule.retainUntil},${due},${dependency.kind},${Option.getOrNull(dependency.connectionId)},${Option.getOrNull(dependency.trialEndsAt)},${Option.getOrNull(dependency.expiresAt)},${noticePolicy(notice).agentVisible ? 1 : 0})
        ON CONFLICT DO NOTHING RETURNING 1`;

      if (inserted.length !== 1) return "repeated" satisfies NoticeAdmission;
      yield* (yield* StoreAlarm).preserve(due);

      return "staged" satisfies NoticeAdmission;
    })
  );
});
