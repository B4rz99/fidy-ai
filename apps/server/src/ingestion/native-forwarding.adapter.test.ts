import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { DateTime, Effect, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import {
  native,
  nativeTransactionReadPlatform,
  nativeUserPlatform,
} from "~/test-support/user-store.test-fixture";
import { alice, seed } from "~/test-support/financial-user-store.test-fixture";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";

const readForwarding = (
  runtime: Miniflare
): Effect.Effect<Awaited<ReturnType<typeof runtime.dispatchFetch>>> =>
  native(() =>
    runtime.dispatchFetch(
      `https://${productionTopology.ingress.hostname}/ingestion/email-forwarding`,
      {
        headers: {
          origin: browserOrigins.production,
          "Fidy-Session-Binding": alice.session,
          cookie: `__Host-fidy_session=${alice.bearer}`,
        },
      }
    )
  );

const takeRowsRead = Effect.fnUntraced(function* (runtime: Miniflare) {
  const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));

  const reply = yield* native(() =>
    users.getByName(alice.user).fetch("https://fixture.invalid/rows-read")
  );

  return yield* Schema.decodeUnknownEffect(Schema.Int)(yield* native(() => reply.json()));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "discloses the same consent-bound forwarding address only after exact directory registration",
    () =>
      Effect.gen(function* () {
        const create = yield* nativeUserPlatform;
        const runtime = yield* create();
        const owner = yield* seed(runtime, alice);
        yield* owner.exec(
          "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES ('grant',?,'processing_grant',?)",
          alice.user,
          owner.now
        );

        const read = (): ReturnType<typeof readForwarding> => readForwarding(runtime);
        const response = yield* read();
        expect(response.status).toBe(200);
        const first = yield* native(() => response.json());

        const disclosed = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            data: Schema.Struct({ address: Schema.Struct({ address: Schema.String }) }),
          })
        )(first);

        expect(disclosed.data.address.address).toMatch(/^[a-z0-9_-]{24,64}@fidymail\.com$/u);
        yield* native(() =>
          owner.directory.exec("ALTER TABLE external_event_routes RENAME TO offline")
        );
        const unavailable = yield* read();
        expect(unavailable.status).toBe(503);
        expect(yield* native(() => unavailable.text())).not.toContain("@fidymail.com");
        yield* native(() =>
          owner.directory.exec("ALTER TABLE offline RENAME TO external_event_routes")
        );
        const again = yield* read();
        expect(yield* native(() => again.json())).toEqual(first);
      })
  );
  test.effect(
    "counts the Free emails of the month without work proportional to its uncapped usage",
    () =>
      Effect.gen(function* () {
        const create = yield* nativeTransactionReadPlatform;
        const runtime = yield* create();
        const owner = yield* seed(runtime, alice, false);
        yield* owner.exec(
          "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES ('grant',?,'processing_grant',?)",
          alice.user,
          owner.now
        );

        const month = DateTime.makeUnsafe(owner.now).pipe(
          DateTime.setZone(DateTime.zoneMakeNamedUnsafe("America/Bogota")),
          DateTime.startOf("month")
        );

        const consume = (
          usage: Readonly<{ allowance: string; units: 0 | 1; count: number; month: DateTime.Zoned }>
        ): ReturnType<typeof owner.exec> =>
          owner.exec(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO commercial_allowance_consumptions SELECT ?2,?3,?4||'-'||?5||'-'||i,?4,?4,?5 FROM n",
            usage.count,
            alice.user,
            usage.allowance,
            DateTime.toEpochMillis(usage.month),
            usage.units
          );

        yield* consume({ allowance: "canonical_call", units: 0, count: 2000, month });
        yield* consume({ allowance: "forwarded_email", units: 0, count: 2000, month });
        yield* consume({ allowance: "forwarded_email", units: 1, count: 3, month });
        yield* consume({
          allowance: "forwarded_email",
          units: 1,
          count: 5,
          month: DateTime.subtract(month, { months: 1 }),
        });

        yield* takeRowsRead(runtime);
        const response = yield* readForwarding(runtime);
        const rowsRead = yield* takeRowsRead(runtime);
        expect(response.status).toBe(200);
        expect(yield* native(() => response.json())).toMatchObject({
          data: { remainingThisMonth: 27 },
        });
        expect(rowsRead).toBeGreaterThan(0);
        expect(rowsRead).toBeLessThan(500);
      })
  );
});
