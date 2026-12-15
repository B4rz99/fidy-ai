import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Predicate, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "./model.pure";
import { generateDkimKey, signDkim } from "~/test-support/dkim-signing.test-fixture";
import { publishKey } from "~/test-support/forwarding-journey.test-fixture";
import { nativeGrantWithScopes, protocolFor } from "~/test-support/native-grant.test-fixture";
import { native, nativeOAuthEmailPlatform } from "~/test-support/user-store.test-fixture";

const bankEmail = (to: string): string =>
  [
    "From: DAVIbank <DAVIbankInforma@davibank.com>",
    "To: " + to,
    "Subject: Compra",
    "Date: Thu, 15 Jan 2026 10:15:30 -0500",
    "MIME-Version: 1.0",
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "",
    "iVBORw0KGgo=",
    "",
  ]
    .join("\n")
    .replaceAll(/\r?\n/gu, "\r\n");

const ToolReply = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Literal(false),
    structuredContent: Schema.Struct({ data: Schema.Unknown }),
  }),
});

const callTool = Effect.fn(function* (
  protocol: ReturnType<typeof protocolFor>,
  token: string,
  name: string
) {
  const response = yield* protocol(token, "tools/call", { name, args: {} });

  expect(response.status).toBe(200);

  return yield* Schema.decodeUnknownEffect(ToolReply)(yield* native(() => response.json()));
});

const readNotices = Effect.fn(function* (protocol: ReturnType<typeof protocolFor>, token: string) {
  const reply = yield* callTool(protocol, token, "notices.listNotices");

  return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ notice: Notice })), {
    errors: "all",
  })(reply.result.structuredContent.data);
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "an automatic capture that lands in NeedsReview stages a Notice the agent reads with the review item",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          nativeOAuthEmailPlatform
        );

        const protocol = protocolFor(runtime);

        const setup = yield* callTool(
          protocol,
          credential.access_token,
          "ingestion.getEmailForwarding"
        );

        const { address } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ address: Schema.Struct({ address: Schema.String }) })
        )(setup.result.structuredContent.data);

        const key = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

        const signed = yield* signDkim(bankEmail(address.address), {
          key,
          domain: "davibank.com",
          selector: "bank2026",
          headers: ["from", "to", "subject", "date", "content-type"],
        });

        const { PRIVATE_EMAIL: worker } = yield* native(() =>
          runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
        );

        const sent = yield* native(() =>
          worker.fetch("https://fixture.invalid/production", {
            method: "POST",
            headers: { "fidy-fixture-to": address.address },
            body: signed,
          })
        );

        expect(sent.status).toBe(204);

        const isAnnouncement = ({ notice }: { readonly notice: Notice }): boolean =>
          Predicate.isTagged(notice, "CaptureNeedsReview");

        const listed = yield* readNotices(protocol, credential.access_token).pipe(
          Effect.filterOrFail(
            (notices) => notices.some(isAnnouncement),
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        const announcement = listed.find(isAnnouncement);

        if (announcement === undefined) {
          throw new Error("missing CaptureNeedsReview Notice");
        }

        const reviewNotice = yield* Schema.decodeUnknownEffect(Notice.cases.CaptureNeedsReview)(
          announcement.notice
        );

        const workspaceResponse = yield* protocol(credential.access_token, "tools/call", {
          name: "ingestion.getReviewWorkspace",
          args: { query: {} },
        });

        expect(workspaceResponse.status).toBe(200);

        const workspace = yield* Schema.decodeUnknownEffect(ToolReply)(
          yield* native(() => workspaceResponse.json())
        );

        const items = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) })
        )(workspace.result.structuredContent.data);

        expect(items.items.map(({ id }) => id)).toContain(reviewNotice.item);
      })
  );
});
