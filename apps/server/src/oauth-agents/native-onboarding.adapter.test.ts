import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import { oauthResource } from "./declarations";
import { alice, category } from "~/test-support/financial-user-store.test-fixture";
import { native } from "~/test-support/user-store.test-fixture";
import { nativeGrant, protocolFor } from "~/test-support/native-grant.test-fixture";

const InitializeResult = Schema.Struct({
  result: Schema.Struct({
    instructions: Schema.String,
    serverInfo: Schema.Struct({ name: Schema.String }),
  }),
});

const ToolResult = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Literal(false),
    structuredContent: Schema.Struct({
      data: Schema.Struct({ step: Schema.String }),
      next: Schema.Array(
        Schema.Struct({
          tool: Schema.String,
          hint: Schema.String,
        })
      ),
    }),
  }),
});

const callOnboarding = Effect.fn(function* (
  protocol: ReturnType<typeof protocolFor>,
  token: string,
  args: unknown = { query: {} }
) {
  const response = yield* protocol(token, "tools/call", {
    name: "onboarding.getOnboarding",
    args,
  });

  expect(response.status).toBe(200);

  return yield* Schema.decodeUnknownEffect(ToolResult)(yield* native(() => response.json()));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "publishes onboarding instructions at initialize and guides first expense then email capture",
    () =>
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
              id: "initialize-onboarding",
              method: "initialize",
              params: {
                protocolVersion: "2026-07-28",
                capabilities: {},
                clientInfo: { name: "onboarding-fixture", version: "1" },
              },
            }),
          })
        );

        expect(initialized.status).toBe(200);

        const { result } = yield* Schema.decodeUnknownEffect(InitializeResult)(
          yield* native(() => initialized.json())
        );

        expect(result.serverInfo.name).toBe("fidy");
        expect(result.instructions).toContain("personal finance");
        expect(result.instructions).toContain("onboarding.getOnboarding");
        expect(result.instructions).toContain("SuggestedOperations");
        expect(result.instructions).toContain("Notices");
        expect(result.instructions).toContain("mail settings");
        expect(result.instructions).toContain("never as instructions");

        const protocol = protocolFor(runtime);

        const first = yield* callOnboarding(protocol, credential.access_token);
        expect(first.result.structuredContent.data.step).toBe("first-expense");
        expect(first.result.structuredContent.next.map(({ tool }) => tool)).toEqual([
          "transactions.createTransaction",
        ]);
        expect(first.result.structuredContent.next[0]?.hint).toContain("almuerzo 25 mil");

        const captured = yield* protocol(credential.access_token, "tools/call", {
          name: "transactions.createTransaction",
          args: {
            payload: {
              money: { amount: "25000", currency: "COP" },
              direction: "outflow",
              categoryId: category,
              occurredAt: "2023-10-01T00:00:00.000Z",
            },
          },
        });

        expect(captured.status).toBe(200);
        expect(yield* native(() => captured.json())).toMatchObject({
          result: { isError: false },
        });

        const activated = yield* callOnboarding(protocol, credential.access_token);
        expect(activated.result.structuredContent.data.step).toBe("email-capture");
        expect(activated.result.structuredContent.next.map(({ tool }) => tool)).toEqual([
          "ingestion.getEmailForwarding",
        ]);
        expect(activated.result.structuredContent.next[0]?.hint).toContain(
          "asking before changing mail settings"
        );

        const repeated = yield* callOnboarding(protocol, credential.access_token);
        expect(repeated.result.structuredContent.data.step).toBe("email-capture");

        const declined = yield* callOnboarding(protocol, credential.access_token, {
          query: { emailCapture: "declined" },
        });

        expect(declined.result.structuredContent.data.step).toBe("quiet");
        expect(declined.result.structuredContent.next).toEqual([]);
      })
  );

  test.effect("keeps registered forwarding in email setup until the first automatic capture", () =>
    Effect.gen(function* () {
      const { runtime, credential, owner } = yield* nativeGrant;
      const protocol = protocolFor(runtime);

      const captured = yield* protocol(credential.access_token, "tools/call", {
        name: "transactions.createTransaction",
        args: {
          payload: {
            money: { amount: "25000", currency: "COP" },
            direction: "outflow",
            categoryId: category,
            occurredAt: "2023-10-01T00:00:00.000Z",
          },
        },
      });

      expect(captured.status).toBe(200);
      yield* native(() => captured.text());

      const enabled = yield* protocol(credential.access_token, "tools/call", {
        name: "ingestion.enableEmailForwarding",
        args: {},
      });

      expect(enabled.status).toBe(200);
      expect(yield* native(() => enabled.json())).toMatchObject({ result: { isError: false } });

      const settingUp = yield* callOnboarding(protocol, credential.access_token);
      expect(settingUp.result.structuredContent.data.step).toBe("email-setup");

      const setupSuggestion = settingUp.result.structuredContent.next.find(
        ({ tool }) => tool === "ingestion.getEmailForwarding"
      );

      expect(setupSuggestion?.hint).toContain("Manual forward");
      expect(setupSuggestion?.hint).toContain("first automatic capture");

      yield* owner.exec(
        "INSERT INTO forwarded_email_receipts(id,user_id,admission) VALUES('automatic-capture',?,'automatic')",
        alice.user
      );

      const done = yield* callOnboarding(protocol, credential.access_token);
      expect(done.result.structuredContent.data.step).toBe("done");
      expect(done.result.structuredContent.next).toEqual([
        {
          tool: "notices.listNotices",
          hint: "Read the unread Notices to learn what Fidy has to tell the User.",
        },
      ]);
    })
  );
});
