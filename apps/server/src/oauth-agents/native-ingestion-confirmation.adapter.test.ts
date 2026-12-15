import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Data, Effect, Schema } from "effect";
import { expect } from "vitest";
import { native } from "~/test-support/user-store.test-fixture";
import { alice } from "~/test-support/financial-user-store.test-fixture";
import type { ReviewCommand } from "~/ingestion/model.pure";
import { nativeGrant, protocolFor } from "~/test-support/native-grant.test-fixture";

const ReviewWire = Data.taggedEnum<typeof ReviewCommand.Encoded>();

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect("applies an OAuth review edit directly without native confirmation", () =>
    Effect.gen(function* () {
      const { owner, runtime, credential } = yield* nativeGrant,
        id = "30000000-0000-4000-8000-000000000041";

      yield* owner.exec(
        "INSERT INTO forwarded_email_receipts(id,user_id,received_at_ms,expires_at_ms) VALUES(?,?,?,?)",
        id,
        alice.user,
        owner.now,
        owner.now + 86400000
      );
      yield* owner.exec(
        "INSERT INTO ingestion_review_items(id,user_id,source_kind,email_receipt_id,reason,created_at_ms,evidence_expires_at_ms,service_market,locale,time_zone) VALUES(?,?,'email',?,'unknown-format',?,?,'CO','es-CO','America/Bogota')",
        id,
        alice.user,
        id,
        owner.now,
        owner.now + 86400000
      );
      const protocol = protocolFor(runtime);

      const invoke = (revision: number): ReturnType<typeof protocol> =>
        protocol(credential.access_token, "tools/call", {
          name: "ingestion.applyReviewEdit",
          args: { payload: ReviewWire.Skip({ items: [{ id, revision }] }) },
        });

      const applied = yield* invoke(0);
      const appliedText = yield* native(() => applied.text());
      expect(
        yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(appliedText)
      ).toMatchObject({ result: { isError: false } });
      expect(appliedText).not.toContain("requestState");
      expect(
        yield* owner.exec(
          "SELECT workspace_state,workspace_revision FROM ingestion_review_items WHERE id=?",
          id
        )
      ).toEqual([{ workspace_state: "skipped", workspace_revision: 1 }]);

      const stale = yield* invoke(0);
      expect(yield* native(() => stale.json())).toMatchObject({ result: { isError: true } });
    })
  );

  test.effect("resolves a statement review item directly without native confirmation", () =>
    Effect.gen(function* () {
      const { owner, runtime, credential } = yield* nativeGrant,
        submission = "30000000-0000-4000-8000-000000000064",
        first = "30000000-0000-4000-8000-000000000065",
        deadline = owner.now + 86400000,
        sha = "a".repeat(64);

      yield* owner.exec(
        "INSERT INTO statement_staging_objects(id,user_id,object_key,byte_length,sha256,status,created_at_ms,expires_at_ms,published_submission_id,source_format) VALUES(?,?,?,24,?,'published',?,?,?,'csv')",
        submission,
        alice.user,
        "users/" + alice.user + "/staging/statement/v1/" + submission,
        sha,
        owner.now,
        deadline,
        submission
      );
      yield* owner.exec(
        "INSERT INTO statement_submissions(id,user_id,idempotency_key,staging_id,submitted_at_ms,source_format,parser_revision,service_market,locale,time_zone,status,started_at_ms,completed_at_ms,retention_expires_at_ms,clarification_state,clarification_expires_at_ms,processed_rows,processed_review_rows) VALUES(?,?,?,?,?,'csv','statement-v1','CO','es-CO','America/Bogota','completed',?,?,?,'awaiting',?,2,2)",
        submission,
        alice.user,
        submission,
        submission,
        owner.now,
        owner.now,
        owner.now,
        deadline,
        deadline
      );
      yield* owner.exec(
        "INSERT INTO ingestion_review_items(id,user_id,source_kind,statement_submission_id,record_number,reason,created_at_ms,evidence_expires_at_ms,service_market,locale,time_zone,source_format,parser_revision,extractor_revision,original_evidence,issues_json,evidence_state) VALUES(?,?,'statement',?,?,'mapping-unavailable',?,?,'CO','es-CO','America/Bogota','csv','statement-v1','mechanical-v1','private-only','[]','retained')",
        first,
        alice.user,
        submission,
        1,
        owner.now,
        deadline
      );

      const protocol = protocolFor(runtime);

      const resolved = yield* protocol(credential.access_token, "tools/call", {
        name: "ingestion.resolveNeedsReviewItem",
        args: {
          params: { id: first },
          payload: {
            extraction: {
              direction: "outflow",
              money: { amount: "4200", currency: "COP" },
              occurredAt: "2025-11-01T12:00:00.000Z",
            },
          },
        },
      });

      const resolvedText = yield* native(() => resolved.text());
      expect(
        yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(resolvedText)
      ).toMatchObject({ result: { isError: false } });
      expect(resolvedText).not.toContain("requestState");
      expect(yield* owner.exec("SELECT statement_submission_id FROM source_attestations")).toEqual([
        { statement_submission_id: submission },
      ]);
    })
  );
});
