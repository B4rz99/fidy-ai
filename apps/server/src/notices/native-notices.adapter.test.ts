import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "./model.pure";
import { alice } from "~/test-support/financial-user-store.test-fixture";
import {
  additionalGrant,
  nativeGrant,
  protocolFor,
} from "~/test-support/native-grant.test-fixture";
import { native } from "~/test-support/user-store.test-fixture";

const dayMs = 86_400_000;

type Exec = (sql: string, ...bindings: ReadonlyArray<unknown>) => Effect.Effect<unknown>;

const insertNotice = (
  input: {
    readonly exec: Exec;
    readonly kind: string;
    readonly naturalKey: string;
    readonly notice: string;
    readonly stagedMs: number;
    readonly id: string;
  } & Partial<
    Readonly<{
      notBeforeMs: number;
      dependency: Readonly<{ kind: "ProviderLink"; trialEndsAt: number }>;
    }>
  >
): Effect.Effect<unknown> => {
  const dependency = input.dependency;

  const base = [
    input.id,
    alice.user,
    input.kind,
    input.naturalKey,
    input.notice,
    input.id,
    input.stagedMs,
    input.notBeforeMs ?? input.stagedMs,
    input.stagedMs + dayMs,
    input.stagedMs + 7 * dayMs,
    input.stagedMs,
    input.kind === "WhatsAppConnected" ? 0 : 1,
  ];

  if (dependency === undefined) {
    return input.exec(
      "INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,agent_visible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      ...base
    );
  }

  return input.exec(
    "INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,dependency_kind,dependency_trial_ends_ms,dependency_expires_ms,agent_visible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ...base.slice(0, 11),
    dependency.kind,
    dependency.trialEndsAt,
    null,
    base[11]
  );
};

const manualForward = (receipt: string, text: string): string =>
  '{"_tag":"ManualForwardOutcome","receipt":"' + receipt + '","text":"' + text + '"}';

const ToolReply = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});

const callTool = Effect.fn(function* (input: {
  readonly protocol: ReturnType<typeof protocolFor>;
  readonly token: string;
  readonly name: string;
}) {
  const response = yield* input.protocol(input.token, "tools/call", {
    name: input.name,
    args: {},
  });

  expect(response.status).toBe(200);

  const reply = yield* Schema.decodeUnknownEffect(ToolReply)(yield* native(() => response.json()));

  return reply.result.structuredContent;
});

const markSeen = Effect.fn(function* (input: {
  readonly protocol: ReturnType<typeof protocolFor>;
  readonly token: string;
  readonly ids: ReadonlyArray<string>;
}) {
  const response = yield* input.protocol(input.token, "tools/call", {
    name: "notices.markNoticesSeen",
    args: { payload: { ids: input.ids } },
  });

  expect(response.status).toBe(200);
  yield* native(() => response.text());
});

const dataOf = Effect.fn(function* (structured: unknown) {
  return (yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Json }))(structured)).data;
});

const nextOf = Effect.fn(function* (structured: unknown) {
  return (yield* Schema.decodeUnknownEffect(Schema.Struct({ next: Schema.Array(Schema.Unknown) }))(
    structured
  )).next;
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "a User-owned agent reads recent Notices through the MCP query and they are no longer new for another connection once marked seen",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, credential } = yield* nativeGrant;
        const now = yield* Clock.currentTimeMillis;

        yield* insertNotice({
          exec: owner.exec,
          kind: "ManualForwardOutcome",
          naturalKey: "receipt-1",
          notice: manualForward(
            "10000000-0000-4000-8000-000000000902",
            "Registré $36.900 en Comercio (Restaurantes)."
          ),
          stagedMs: now - 1000,
          id: "10000000-0000-4000-8000-0000000000a1",
        });
        yield* insertNotice({
          exec: owner.exec,
          kind: "UnsupportedSender",
          naturalKey: "digest-1",
          notice:
            '{"_tag":"UnsupportedSender","digest":"' +
            "ab".repeat(32) +
            '","text":"Ese remitente no es un banco que entienda todavía."}',
          stagedMs: now - 2000,
          id: "10000000-0000-4000-8000-0000000000a2",
        });
        yield* insertNotice({
          exec: owner.exec,
          kind: "GmailForwardingVerified",
          naturalKey: "digest-1",
          notice: '{"_tag":"GmailForwardingVerified","digest":"' + "cd".repeat(32) + '"}',
          stagedMs: now - 3000,
          id: "10000000-0000-4000-8000-0000000000a3",
        });
        yield* insertNotice({
          exec: owner.exec,
          kind: "WhatsAppConnected",
          naturalKey: "",
          notice: '{"_tag":"WhatsAppConnected"}',
          stagedMs: now - 4000,
          id: "10000000-0000-4000-8000-0000000000a4",
        });

        const protocol = protocolFor(runtime);

        const first = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "notices.listNotices",
        });

        const notices = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ id: Schema.String, notice: Notice })),
          { errors: "all" }
        )(yield* dataOf(first));

        expect(notices.map(({ notice }) => notice._tag)).toEqual([
          "ManualForwardOutcome",
          "UnsupportedSender",
          "GmailForwardingVerified",
        ]);

        const repeated = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "notices.listNotices",
        });

        expect(
          yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(yield* dataOf(repeated))
        ).toHaveLength(3);

        yield* markSeen({
          protocol,
          token: credential.access_token,
          ids: notices.map(({ id }) => id),
        });

        const second = yield* additionalGrant(runtime);

        const reread = yield* callTool({
          protocol,
          token: second.credential.access_token,
          name: "notices.listNotices",
        });

        const seen = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ seenAt: Schema.NullOr(Schema.String) }))
        )(yield* dataOf(reread));

        expect(seen).toHaveLength(3);
        expect(seen.every(({ seenAt }) => seenAt !== null)).toBe(true);
      })
  );

  test.effect("canonical responses suggest reading Notices only while unread ones exist", () =>
    Effect.gen(function* () {
      const { owner, credential, runtime } = yield* nativeGrant;
      const now = yield* Clock.currentTimeMillis;
      const protocol = protocolFor(runtime);

      const before = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "categories.listCategories",
      });

      expect(yield* nextOf(before)).toEqual([]);

      yield* insertNotice({
        exec: owner.exec,
        kind: "ManualForwardOutcome",
        naturalKey: "receipt-2",
        notice: manualForward("10000000-0000-4000-8000-000000000903", "Registré $12.000 en Café."),
        stagedMs: now - 1000,
        id: "10000000-0000-4000-8000-0000000000b1",
      });

      const unread = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "categories.listCategories",
      });

      const suggestion = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ tool: Schema.String }))
      )(yield* nextOf(unread));

      expect(suggestion[0]?.tool).toBe("notices.listNotices");

      const listed = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "notices.listNotices",
      });

      const stillUnread = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "categories.listCategories",
      });

      expect(
        (yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ tool: Schema.String })))(
          yield* nextOf(stillUnread)
        ))[0]?.tool
      ).toBe("notices.listNotices");

      const ids = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String }))
      )(yield* dataOf(listed));

      yield* markSeen({
        protocol,
        token: credential.access_token,
        ids: ids.map(({ id }) => id),
      });

      const settled = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "categories.listCategories",
      });

      expect(yield* nextOf(settled)).toEqual([]);
    })
  );

  test.effect("suggests an unread Notice beyond the first listing page", () =>
    Effect.gen(function* () {
      const { owner, credential, runtime } = yield* nativeGrant;
      const now = yield* Clock.currentTimeMillis;
      const protocol = protocolFor(runtime);

      yield* insertNotice({
        exec: owner.exec,
        kind: "ManualForwardOutcome",
        naturalKey: "receipt-scan-oldest",
        notice: manualForward("10000000-0000-4000-8000-000000000904", "Registré $8.000 en Café."),
        stagedMs: now - 51_000,
        id: "10000000-0000-4000-8000-0000000000f1",
      });

      yield* Effect.forEach(
        Array.from({ length: 50 }, (_, index) => index),
        (index) =>
          insertNotice({
            exec: owner.exec,
            kind: "ManualForwardOutcome",
            naturalKey: "receipt-scan-" + String(index),
            notice: manualForward(
              "10000000-0000-4000-8000-0000000009" + String(10 + index),
              "Registré $12.000 en Café."
            ),
            stagedMs: now - index * 1000,
            id: "10000000-0000-4000-8000-" + (0x100 + index).toString(16).padStart(12, "0"),
          }),
        { discard: true }
      );

      const listed = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "notices.listNotices",
      });

      const firstPage = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String }))
      )(yield* dataOf(listed));

      expect(firstPage).toHaveLength(50);
      expect(firstPage.some(({ id }) => id === "10000000-0000-4000-8000-0000000000f1")).toBe(false);

      yield* markSeen({
        protocol,
        token: credential.access_token,
        ids: firstPage.map(({ id }) => id),
      });

      const suggested = yield* callTool({
        protocol,
        token: credential.access_token,
        name: "categories.listCategories",
      });

      expect(
        (yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ tool: Schema.String })))(
          yield* nextOf(suggested)
        ))[0]?.tool
      ).toBe("notices.listNotices");
    })
  );

  test.effect(
    "lists a wanted Notice beyond fifty unwanted newer ones and stops suggesting it once seen",
    () =>
      Effect.gen(function* () {
        const { owner, credential, runtime } = yield* nativeGrant;
        const now = yield* Clock.currentTimeMillis;
        const protocol = protocolFor(runtime);
        const wantedId = "10000000-0000-4000-8000-0000000000e1";

        yield* owner.exec(
          "INSERT INTO provider_credentials(issuer,subject,user_id,established_at_ms) VALUES(?,?,?,?)",
          "https://issuer.example",
          "notice-filter-subject",
          alice.user,
          now
        );
        yield* insertNotice({
          exec: owner.exec,
          kind: "ManualForwardOutcome",
          naturalKey: "receipt-wanted-oldest",
          notice: manualForward("10000000-0000-4000-8000-000000000905", "Registré $8.000 en Café."),
          stagedMs: now - 51_000,
          id: wantedId,
        });

        yield* Effect.forEach(
          Array.from({ length: 50 }, (_, index) => index),
          (index) => {
            const trialEndsAt = now + (index + 2) * dayMs;

            return insertNotice({
              exec: owner.exec,
              kind: "ProviderLinkReminder",
              naturalKey: "unwanted-" + String(index),
              notice: '{"_tag":"ProviderLinkReminder","trialEndsAt":' + String(trialEndsAt) + "}",
              stagedMs: now - index * 1000,
              id: "10000000-0000-4000-8000-" + (0x200 + index).toString(16).padStart(12, "0"),
              dependency: { kind: "ProviderLink", trialEndsAt },
            });
          },
          { discard: true }
        );

        const listed = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "notices.listNotices",
        });

        expect(
          yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))(
            yield* dataOf(listed)
          )
        ).toEqual([{ id: wantedId }]);

        const unread = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "categories.listCategories",
        });

        expect(
          (yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ tool: Schema.String })))(
            yield* nextOf(unread)
          ))[0]?.tool
        ).toBe("notices.listNotices");

        yield* markSeen({ protocol, token: credential.access_token, ids: [wantedId] });

        const settled = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "categories.listCategories",
        });

        expect(yield* nextOf(settled)).toEqual([]);
      })
  );

  test.effect(
    "a Notice staged for the future is neither listed nor suggested until it is due",
    () =>
      Effect.gen(function* () {
        const { owner, credential, runtime } = yield* nativeGrant;
        const now = yield* Clock.currentTimeMillis;
        const protocol = protocolFor(runtime);

        const trialEndsAt = now + 7 * dayMs;

        yield* owner.exec(
          "UPDATE users SET trial_started_at_ms=?,trial_ends_at_ms=? WHERE id=?",
          now,
          trialEndsAt,
          alice.user
        );

        yield* insertNotice({
          exec: owner.exec,
          kind: "ProviderLinkReminder",
          naturalKey: String(trialEndsAt),
          notice: '{"_tag":"ProviderLinkReminder","trialEndsAt":' + String(trialEndsAt) + "}",
          stagedMs: now - 1000,
          notBeforeMs: now + dayMs,
          id: "10000000-0000-4000-8000-0000000000d1",
        });

        const before = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "categories.listCategories",
        });

        expect(yield* nextOf(before)).toEqual([]);

        const hidden = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "notices.listNotices",
        });

        expect(
          yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(yield* dataOf(hidden))
        ).toEqual([]);

        yield* owner.exec(
          "UPDATE notices SET not_before_ms=? WHERE id=?",
          now - 1,
          "10000000-0000-4000-8000-0000000000d1"
        );

        const due = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "notices.listNotices",
        });

        expect(
          yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(yield* dataOf(due))
        ).toHaveLength(1);

        const suggested = yield* callTool({
          protocol,
          token: credential.access_token,
          name: "categories.listCategories",
        });

        expect(
          (yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ tool: Schema.String })))(
            yield* nextOf(suggested)
          ))[0]?.tool
        ).toBe("notices.listNotices");
      })
  );
});
