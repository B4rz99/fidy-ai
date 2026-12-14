import { withStoreCapacity } from "../../cloudflare/runtime/sqlite/operations";
import { repairSeriesAlarm } from "~/recurring/internal/sqlite-series";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect } from "effect";
import { type UserId } from "~/core/identity/contract";

export {
  dispatchSeries as dispatchLocalRecurringSeries,
  recoverSeries as recoverLocalRecurringSeries,
  readSeries as readLocalRecurringSeries,
} from "~/recurring/internal/sqlite-series";

export const ownsLocalRecurringSeries = Effect.fn(function* (user: UserId, id: string) {
  const sql = yield* SqliteClient;

  return (
    (yield* sql`SELECT 1 FROM recurring_series WHERE user_id=${user} AND id=${id}`).length === 1
  );
});

export const repairLocalRecurringAlarm = Effect.fnUntraced(function* (
  current: number,
  storage: DurableObjectStorage,
  owns: (id: string) => boolean
) {
  return yield* withStoreCapacity("required")(repairSeriesAlarm(current, storage, owns));
});
