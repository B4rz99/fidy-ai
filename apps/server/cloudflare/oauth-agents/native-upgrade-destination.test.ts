import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schema } from "effect";
import { expect } from "vitest";
import { allowancePeriod } from "../../src/core/quotas/operations";
import { oauthIssuer } from "../../src/shell/oauth-agents/contract";
import { alice, category } from "../financial-user-store.test-fixture";
import { native } from "../user-store.test-fixture";
import { nativeGrant, protocolFor } from "./native-grant.test-fixture";

const upgradeHref = "https://app.fidyapp.com/upgrade";

const seedExhaustedAllowance = Effect.fn(function* (
  owner: Effect.Success<typeof nativeGrant>["owner"]
) {
  const current = yield* Clock.currentTimeMillis;
  const starts = DateTime.toEpochMillis(allowancePeriod(DateTime.makeUnsafe(current)).startsAt);
  yield* owner.exec(
    "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<50) INSERT INTO commercial_allowance_consumptions SELECT ?,'canonical_call','fixture-'||n,?,?,1 FROM numbers",
    alice.user,
    starts,
    current
  );
  yield* owner.exec(
    "UPDATE users SET trial_started_at_ms=?,trial_ends_at_ms=?",
    current - 604800001,
    current - 1
  );
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect("carries the upgrade destination on quota_exhausted through MCP and PAT HTTP", () =>
    Effect.gen(function* () {
      const fixture = yield* nativeGrant;
      const { session, owner, runtime, credential } = fixture;

      const issued = yield* session("/pats", alice, {
        requestId: "816551ab-a25e-4167-b87c-f7cc68890071",
        grant: {
          recipientLabel: "CLI",
          scopes: ["write", "read"],
          lifetimeDays: 7,
          reviewExpiresAt: DateTime.formatIso(DateTime.makeUnsafe(owner.now + 604800000)),
        },
      });

      expect(issued.status).toBe(200);

      const {
        data: { bearer },
      } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ data: Schema.Struct({ bearer: Schema.String }) })
      )(yield* native(() => issued.json()));

      yield* seedExhaustedAllowance(owner);

      const payload = { categoryId: category, cap: { amount: "1000", currency: "COP" } };
      const protocol = protocolFor(runtime);

      const agent = yield* protocol(credential.access_token, "tools/call", {
        name: "budgets.createBudget",
        args: { payload },
        retryKey: "upgrade-destination-quota",
      });

      const result = yield* native(() => agent.json());

      expect(result).toMatchObject({
        result: {
          isError: true,
          structuredContent: {
            error: {
              code: "quota_exhausted",
              allowance: "canonical_call",
              resetsAt: expect.any(String),
            },
            next: [
              {
                destination: upgradeHref,
                reason:
                  "Pro access removes this Free allowance; send the User to this destination to subscribe.",
              },
            ],
          },
        },
      });

      const direct = yield* native(() =>
        runtime.dispatchFetch(oauthIssuer + "/budgets", {
          method: "POST",
          headers: {
            authorization: "Bearer " + bearer,
            "content-type": "application/json",
            "cf-connecting-ip": "192.0.2.49",
            "Fidy-Retry-Key": "upgrade-destination-quota",
          },
          body: JSON.stringify(payload),
        })
      );

      expect(direct.status).toBe(429);
      expect(yield* native(() => direct.json())).toMatchObject({
        error: {
          code: "quota_exhausted",
          allowance: "canonical_call",
          resetsAt: expect.any(String),
        },
        next: [
          {
            destination: upgradeHref,
            reason:
              "Pro access removes this Free allowance; send the User to this destination to subscribe.",
          },
        ],
      });
    })
  );
});
