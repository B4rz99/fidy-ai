import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import { oauthResource } from "../../src/shell/oauth-agents/contract";
import { native } from "../user-store.test-fixture";
import { nativeGrant, protocolFor } from "../native-grant.test-fixture";

const ForwardingToolResult = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Literal(false),
    structuredContent: Schema.Struct({
      data: Schema.Struct({
        address: Schema.Struct({ address: Schema.String }),
        filter: Schema.Struct({ criteria: Schema.String, revision: Schema.String }),
        steps: Schema.Array(Schema.Struct({ id: Schema.String, instruction: Schema.String })),
        setupStatus: Schema.String,
      }),
    }),
  }),
});

const InitializeResult = Schema.Struct({
  result: Schema.Struct({ instructions: Schema.String }),
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "returns the Forwarding address, filter, revision, steps and status through the MCP setup query",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrant;
        const protocol = protocolFor(runtime);

        const response = yield* protocol(credential.access_token, "tools/call", {
          name: "ingestion.getEmailForwarding",
          args: {},
        });

        expect(response.status).toBe(200);

        const { result } = yield* Schema.decodeUnknownEffect(ForwardingToolResult)(
          yield* native(() => response.json())
        );

        const { data } = result.structuredContent;
        expect(data.address.address).toMatch(/@fidymail\.com$/u);
        expect(data.filter.criteria).toBe(
          "from:(BBVA@bbvanet.com.co OR DAVIbankInforma@davibank.com OR noreply@rappicard.co)"
        );
        expect(data.filter.revision).toMatch(/^senders-[0-9a-f]{8}$/u);
        expect(data.steps.map((step) => step.id)).toEqual([
          "add-forwarding-address",
          "await-verification",
          "create-filter",
        ]);
        expect(data.steps[2]?.instruction).toContain("Reenviarlo a");
        expect(data.setupStatus).toBe("not-started");
      })
  );

  test.effect("teaches the ask-first setup and the test-forward proof in the instructions", () =>
    Effect.gen(function* () {
      const { runtime, credential } = yield* nativeGrant;

      const initialized = yield* native(() =>
        runtime.dispatchFetch(oauthResource, {
          method: "POST",
          headers: {
            "cf-connecting-ip": "192.0.2.75",
            authorization: `Bearer ${credential.access_token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "initialize-setup",
            method: "initialize",
            params: {
              protocolVersion: "2026-07-28",
              capabilities: {},
              clientInfo: { name: "setup-fixture", version: "1" },
            },
          }),
        })
      );

      expect(initialized.status).toBe(200);

      const { result } = yield* Schema.decodeUnknownEffect(InitializeResult)(
        yield* native(() => initialized.json())
      );

      expect(result.instructions).toContain("before changing their mail settings");
      expect(result.instructions).toContain("verification-confirmed");
      expect(result.instructions).toContain("Manual forward");
      expect(result.instructions).toContain("tested email capture");
      expect(result.instructions).toContain("walk the User through the same steps");
    })
  );
});
