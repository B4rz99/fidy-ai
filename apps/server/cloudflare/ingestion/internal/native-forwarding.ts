import {
  canonicalAdmissionUnavailable,
  localPreparationSubject,
  prepareLocalWrite,
  runLocalMutation,
} from "../../canonical-admission/operations";
import { DateTime, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  EmailForwardingAddressId,
  EmailForwardingLocalPart,
  forwardingDomain,
  freeForwardedEmailCap,
  freeForwardedEmailDeferredCap,
} from "../../../src/core/ingestion/contract";
import {
  emailAllowancePeriod,
  emailForwardingSetupSteps,
  gmailForwardingFilterCriteria,
  gmailForwardingFilterRevision,
} from "../../../src/core/ingestion/operations";
import { UserId } from "../../../src/core/identity/contract";
import { activeProUserCondition } from "../../../src/shell/access-tier/operations";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import { ConsentSubject } from "../../../src/shell/consent/contract";
import { allowanceConsumptionCount } from "../../quotas/operations";

import { DirectoryWriteUnavailable, type UserStoreBindings } from "../../directory/contract";
import { reserveExternalEventRoute } from "../../directory/operations";
import { newId } from "../../secret-material/operations";
import { stageNotice } from "../../whatsapp/operations";
import { TranscriptText } from "../../../src/core/agent/contract";
import { Notice } from "../../../src/core/notices/contract";
import type { CatalogOperation } from "../../../src/shell/canonical-catalog/contract";

const addressOperations = Schema.Literals([
  "ingestion.getEmailForwarding",
  "ingestion.enableEmailForwarding",
]);

export const isLocalForwardingOperation = Schema.is(addressOperations);

const Address = Schema.Struct({
  id: EmailForwardingAddressId,
  local_part: EmailForwardingLocalPart,
  issued_at_ms: Schema.Int,
});

const forwardingAddress = (localPart: EmailForwardingLocalPart): string =>
  localPart + "@" + forwardingDomain;

const addressFor = Effect.fn(function* (userId: UserId) {
  const sql = yield* SqliteClient;

  const query = protectConsentStatement({
    subject: ConsentSubject.User({ userId }),
    requirement: "active",
    statement: {
      sql: "SELECT id,local_part,issued_at_ms FROM forwarding_addresses WHERE user_id=?",
      params: [userId],
    },
  });

  const [stored] = yield* sql.unsafe(query.sql, query.params);

  return yield* Schema.decodeUnknownEffect(Address)(stored);
});

const forwardingAllowance = Effect.fn(function* (userId: UserId, current: number) {
  const pro = activeProUserCondition({ userId, nowEpochMs: current });
  const used = allowanceConsumptionCount({ userId, current, allowance: "forwarded_email" });
  const sql = yield* SqliteClient;

  const [raw] = yield* sql.unsafe(
    `SELECT ${pro.sql} AS pro, (${used.sql}) AS used,(SELECT count(*) FROM forwarded_email_receipts WHERE user_id=? AND deferred_checked_at_ms IS NOT NULL) AS deferred`,
    [...pro.params, ...used.params, userId]
  );

  const stats = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ pro: Schema.Int, used: Schema.Int, deferred: Schema.Int })
  )(raw);

  return stats;
});

const registerAddress = Effect.fn(function* (
  user: Option.Option<UserId>,
  directory: UserStoreBindings["DIRECTORY"]
) {
  return yield* Effect.transposeOption(
    Option.map(user, (userId) =>
      Effect.gen(function* () {
        const address = yield* addressFor(userId);
        yield* reserveExternalEventRoute(directory, {
          kind: "forwarding",
          endpoint: forwardingDomain,
          lookup: address.local_part,
          userId,
          operationId: address.id,
          family: "forwarding",
        });

        const sql = yield* SqliteClient;
        yield* sql`UPDATE forwarding_addresses SET route_registered=1 WHERE id=${address.id} AND user_id=${userId} AND local_part=${address.local_part}`;

        return address;
      })
    )
  );
});

const forwardingStatus = Effect.fn(function* ({
  userId,
  current,
  data,
}: {
  userId: UserId;
  current: number;
  data: { id: string; address: string; createdAt: string };
}) {
  const stats = yield* forwardingAllowance(userId, current);
  const sql = yield* SqliteClient;

  const [standing] = yield* sql.unsafe(
    "SELECT verification_confirmed_at_ms AS verified,EXISTS(SELECT 1 FROM forwarded_email_receipts WHERE user_id=? AND admission='automatic') AS automatic FROM forwarding_addresses WHERE user_id=? AND id=?",
    [userId, userId, data.id]
  );

  const progress = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      verified: Schema.NullOr(Schema.Int),
      automatic: Schema.Literals([0, 1]),
    })
  )(standing);

  const verificationStanding =
    progress.verified === null ? ("not-started" as const) : ("verification-confirmed" as const);

  const setupStatus =
    progress.automatic === 1 ? ("first-automatic-capture" as const) : verificationStanding;

  return {
    status: 200,
    outcome: "success",
    body: {
      data: {
        address: data,
        filter: {
          criteria: gmailForwardingFilterCriteria,
          revision: gmailForwardingFilterRevision,
        },
        steps: [...emailForwardingSetupSteps],
        setupStatus,
        ...Option.match(
          Option.liftPredicate(stats, (usage) => usage.pro !== 1),
          {
            onNone: () => ({}),
            onSome: (usage) => ({
              remainingThisMonth: Math.max(0, freeForwardedEmailCap - usage.used),
            }),
          }
        ),
        deferredEmails: stats.deferred,
        deferredCapacityRemaining: Math.max(0, freeForwardedEmailDeferredCap - stats.deferred),
        resetsAt: DateTime.formatIso(
          emailAllowancePeriod(DateTime.makeUnsafe(current)).toExclusive
        ),
      },
      next: [],
    },
  } as const;
});

export const readForwarding = Effect.fnUntraced(function* (userId: UserId, current: number) {
  const address = yield* addressFor(userId);

  const [registered] =
    yield* (yield* SqliteClient)`SELECT 1 FROM forwarding_addresses WHERE user_id=${userId} AND id=${address.id} AND route_registered=1`;

  if (registered === undefined) return yield* new DirectoryWriteUnavailable();

  return yield* forwardingStatus({
    userId,
    current,
    data: {
      id: address.id,
      address: forwardingAddress(address.local_part),
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(address.issued_at_ms)),
    },
  });
});

export const forwardingAddressOf = Effect.fn(function* (userId: UserId) {
  const address = yield* addressFor(userId);

  return forwardingAddress(address.local_part);
});

export const syncAnnouncedFilterRevision = Effect.fn(function* (
  userId: UserId,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  yield* sql`UPDATE forwarding_addresses SET announced_filter_revision=${gmailForwardingFilterRevision} WHERE user_id=${userId} AND route_registered=1 AND announced_filter_revision IS NULL`;

  const changed =
    yield* sql`UPDATE forwarding_addresses SET announced_filter_revision=${gmailForwardingFilterRevision} WHERE user_id=${userId} AND route_registered=1 AND announced_filter_revision<>${gmailForwardingFilterRevision} RETURNING 1`;

  if (changed.length !== 1) return;

  yield* stageNotice(
    userId,
    Notice.cases.SupportedSendersChanged.make({
      revision: gmailForwardingFilterRevision,
      criteria: gmailForwardingFilterCriteria,
    }),
    storage
  );
});

const StaleForwardingUsers = Schema.Array(Schema.Struct({ user_id: UserId }));

export const syncAnnouncedFilterRevisions = Effect.fn(function* (storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const users = yield* Schema.decodeUnknownEffect(StaleForwardingUsers)(
    yield* sql`SELECT DISTINCT user_id FROM forwarding_addresses WHERE route_registered=1 AND (announced_filter_revision IS NULL OR announced_filter_revision<>${gmailForwardingFilterRevision})`
  );

  yield* Effect.forEach(users, ({ user_id }) => syncAnnouncedFilterRevision(user_id, storage), {
    discard: true,
  });

  return { attempted: users.length, failed: 0 };
});

export const dispatchLocalForwarding = Effect.fn(
  function* (unit: {
    request: Request;
    storage: DurableObjectStorage;
    owns: (id: string) => boolean;
    operation: CatalogOperation;
    directory: UserStoreBindings["DIRECTORY"];
  }) {
    const user = yield* localPreparationSubject(unit.request, unit.owns, unit.operation);
    const selected = yield* registerAddress(user, unit.directory);

    return yield* runLocalMutation({
      ...unit,
      input: Effect.succeed(selected),
      work: (reserved, userId, current) =>
        Effect.gen(function* () {
          const address = yield* addressFor(userId);

          if (address.id !== reserved.id || address.local_part !== reserved.local_part) {
            return yield* new DirectoryWriteUnavailable();
          }

          yield* syncAnnouncedFilterRevision(userId, unit.storage);

          const data = {
            id: address.id,
            address: forwardingAddress(address.local_part),
            createdAt: DateTime.formatIso(DateTime.makeUnsafe(address.issued_at_ms)),
          };

          if (unit.operation.id === "ingestion.enableEmailForwarding") {
            yield* announceAddress(userId, data.address, unit.storage);

            return { status: 200, outcome: "success", body: { data, next: [] } } as const;
          }

          return yield* forwardingStatus({ userId, current, data });
        }),
    });
  },
  Effect.tapCause(() =>
    Effect.logWarning({
      component: "ingestion",
      operation: "nativeForwarding",
      outcome: "unavailable",
    })
  ),
  Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
);

export const reserveBatchForwarding = Effect.fn(function* (
  user: UserId,
  directory: UserStoreBindings["DIRECTORY"]
) {
  yield* registerAddress(Option.some(user), directory);
});

const announceAddress = Effect.fn(function* (
  user: UserId,
  address: string,
  storage: DurableObjectStorage
) {
  yield* stageNotice(
    user,
    Notice.cases.ForwardingAddress.make({
      enablement: newId(),
      address: TranscriptText.make(address),
    }),
    storage
  );
});

export const prepareLocalForwardingEnable = Effect.fn(function* (
  userId: UserId,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const address = yield* addressFor(userId);

  const [ready] =
    yield* sql`SELECT 1 FROM forwarding_addresses WHERE user_id=${userId} AND id=${address.id} AND route_registered=1`;

  if (ready === undefined) return yield* new DirectoryWriteUnavailable();

  return prepareLocalWrite({
    targets: ["forwarding"],
    commit: Effect.as(announceAddress(userId, forwardingAddress(address.local_part), storage), {
      status: 200,
      outcome: "success",
      body: {
        data: {
          id: address.id,
          address: forwardingAddress(address.local_part),
          createdAt: DateTime.formatIso(DateTime.makeUnsafe(address.issued_at_ms)),
        },
        next: [],
      },
    }),
  });
});
