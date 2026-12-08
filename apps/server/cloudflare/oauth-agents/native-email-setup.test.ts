import { NodeFileSystem } from "@effect/platform-node";
import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { Effect, Predicate, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "../../src/core/notices/contract";
import { oauthResource } from "../../src/shell/oauth-agents/contract";
import { alice } from "../financial-user-store.test-fixture";
import { manualForward } from "../forwarding-journey.test-fixture";
import { native, nativeOAuthEmailPlatform } from "../user-store.test-fixture";
import { nativeGrant, nativeGrantWithScopes, protocolFor } from "../native-grant.test-fixture";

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

const NoticesToolResult = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Literal(false),
    structuredContent: Schema.Struct({
      data: Schema.Array(
        Schema.Struct({ id: Schema.String, notice: Notice, seenAt: Schema.NullOr(Schema.String) })
      ),
    }),
  }),
});

const hasManualForwardOutcome = (reply: typeof NoticesToolResult.Type): boolean =>
  reply.result.structuredContent.data.some(({ notice }) =>
    Predicate.isTagged(notice, "ManualForwardOutcome")
  );

const oauthEmailPlatform: typeof nativeOAuthEmailPlatform = Effect.map(
  nativeOAuthEmailPlatform,
  (create) =>
    (
      ceiling = "1000000000",
      logs: Array<string> = [],
      deployment: Readonly<Record<string, string>> = {}
    ) =>
      create(ceiling, logs, {
        OPENAI_API_KEY: "fixture-openai",
        HOSTED_AI_MODEL: "gpt-6-luna",
        ...deployment,
      })
);

const bbvaCardPurchase = {
  quotedSender: "BBVA@bbvanet.com.co",
  html: `<table><tr><td><div>A continuaci&oacute;n encuentras el comprobante de la transacci&oacute;n que realizaste.</div>
<div><b>Detalles de la operaci&oacute;n:</b></div><ul>
<li><b>Tarjeta terminada en:</b>&nbsp;*0056</li>
<li><b>Fecha de la operaci&oacute;n:</b>&nbsp;2026-01-19</li>
<li><b>Establecimiento:</b>&nbsp;Comercio ficticio*dl</li>
<li><b>Valor:</b>&nbsp;$36,900.00</li>
<li><b>Hora:</b>&nbsp;18:45</li></ul></td></tr></table>`,
};

const callTool = Effect.fn(function* (
  protocol: ReturnType<typeof protocolFor>,
  token: string,
  name: string
) {
  const response = yield* protocol(token, "tools/call", { name, args: {} });

  expect(response.status).toBe(200);

  return yield* native(() => response.json());
});

const setupForwarding = Effect.fn(function* (
  protocol: ReturnType<typeof protocolFor>,
  token: string
) {
  return yield* Schema.decodeUnknownEffect(ForwardingToolResult)(
    yield* callTool(protocol, token, "ingestion.getEmailForwarding")
  );
});

const readNotices = Effect.fn(function* (protocol: ReturnType<typeof protocolFor>, token: string) {
  return yield* Schema.decodeUnknownEffect(NoticesToolResult)(
    yield* callTool(protocol, token, "notices.listNotices")
  );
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

  test.effect(
    "reads the Manual forward proof Notice with amount, Counterparty and Category through MCP after a raw email",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          oauthEmailPlatform
        );

        const protocol = protocolFor(runtime);
        const setup = yield* setupForwarding(protocol, credential.access_token);
        const recipient = setup.result.structuredContent.data.address.address;

        const provider = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("wompi-fixture", "ProviderState", {
            name: "provider",
          })
        );

        yield* native(() =>
          provider.exec("CREATE TABLE IF NOT EXISTS category_model_replies(content TEXT NOT NULL)")
        );
        yield* native(() =>
          provider.exec(
            "INSERT INTO category_model_replies VALUES(?)",
            JSON.stringify({ confidence: "confident", category: "Restaurantes" })
          )
        );

        const { PRIVATE_EMAIL: worker } = yield* native(() =>
          runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
        );

        const sent = yield* native(() =>
          worker.fetch("https://fixture.invalid/production", {
            method: "POST",
            headers: { "fidy-fixture-to": recipient },
            body: manualForward({ to: recipient, ...bbvaCardPurchase }),
          })
        );

        expect(sent.status).toBe(204);

        const reply = yield* readNotices(protocol, credential.access_token).pipe(
          Effect.filterOrFail(hasManualForwardOutcome, () => "pending" as const),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        const outcome = reply.result.structuredContent.data.find(({ notice }) =>
          Predicate.isTagged(notice, "ManualForwardOutcome")
        );

        const { text } = yield* Schema.decodeUnknownEffect(Notice.cases.ManualForwardOutcome)(
          outcome?.notice
        );

        expect(text).toContain("36.900");
        expect(text).toContain("Comercio ficticio dl");
        expect(text).toContain("Restaurantes");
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
      expect(result.instructions).toContain("SupportedSendersChanged");
    })
  );

  const sendManualForward = Effect.fn(function* (
    runtime: Miniflare,
    recipient: string,
    html: string
  ) {
    const { PRIVATE_EMAIL: worker } = yield* native(() =>
      runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
    );

    const sent = yield* native(() =>
      worker.fetch("https://fixture.invalid/production", {
        method: "POST",
        headers: { "fidy-fixture-to": recipient },
        body: manualForward({
          to: recipient,
          quotedSender: bbvaCardPurchase.quotedSender,
          html,
        }),
      })
    );

    expect(sent.status).toBe(204);
  });

  const senderChangeNotices = (
    reply: typeof NoticesToolResult.Type
  ): typeof NoticesToolResult.Type.result.structuredContent.data =>
    reply.result.structuredContent.data.filter(
      ({ notice, seenAt }) =>
        Predicate.isTagged(notice, "SupportedSendersChanged") && seenAt === null
    );

  const readSenderChange = Effect.fn(function* (
    protocol: ReturnType<typeof protocolFor>,
    token: string
  ) {
    const reply = yield* readNotices(protocol, token).pipe(
      Effect.filterOrFail(
        (read) => senderChangeNotices(read).length > 0,
        () => "pending" as const
      ),
      Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
    );

    return senderChangeNotices(reply);
  });

  test.effect(
    "stages one supported-senders-changed Notice with the setup query's revision and criteria when the senders change",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          oauthEmailPlatform
        );

        const protocol = protocolFor(runtime);
        const setup = yield* setupForwarding(protocol, credential.access_token);
        const { address, filter } = setup.result.structuredContent.data;

        yield* owner.exec(
          "UPDATE forwarding_addresses SET announced_filter_revision='senders-00000000'"
        );

        yield* sendManualForward(runtime, address.address, bbvaCardPurchase.html);

        const changed = yield* readSenderChange(protocol, credential.access_token);

        expect(changed).toHaveLength(1);

        const announcement = yield* Schema.decodeUnknownEffect(
          Notice.cases.SupportedSendersChanged
        )(changed[0]?.notice);

        expect(announcement.revision).toBe(filter.revision);
        expect(announcement.criteria).toBe(filter.criteria);

        const marked = yield* protocol(credential.access_token, "tools/call", {
          name: "notices.markNoticesSeen",
          args: { payload: { ids: changed.map(({ id }) => id) } },
        });

        expect(marked.status).toBe(200);
        yield* native(() => marked.text());

        yield* sendManualForward(
          runtime,
          address.address,
          bbvaCardPurchase.html.replace("36,900.00", "41,200.00")
        );

        const reply = yield* readNotices(protocol, credential.access_token).pipe(
          Effect.filterOrFail(hasManualForwardOutcome, () => "pending" as const),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(senderChangeNotices(reply)).toHaveLength(0);
      })
  );

  test.effect(
    "stages no supported-senders-changed Notice while the User's filter revision is current",
    () =>
      Effect.gen(function* () {
        const { runtime, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          oauthEmailPlatform
        );

        const protocol = protocolFor(runtime);
        const setup = yield* setupForwarding(protocol, credential.access_token);
        const recipient = setup.result.structuredContent.data.address.address;

        yield* sendManualForward(runtime, recipient, bbvaCardPurchase.html);

        const reply = yield* readNotices(protocol, credential.access_token).pipe(
          Effect.filterOrFail(hasManualForwardOutcome, () => "pending" as const),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(senderChangeNotices(reply)).toHaveLength(0);
      })
  );

  test.effect(
    "stages the supported-senders-changed Notice from the User alarm without an email or a setup query",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          oauthEmailPlatform
        );

        const protocol = protocolFor(runtime);
        const setup = yield* setupForwarding(protocol, credential.access_token);
        const { filter } = setup.result.structuredContent.data;

        yield* owner.exec(
          "UPDATE forwarding_addresses SET announced_filter_revision='senders-00000000'"
        );

        const store = (yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(alice.user);

        const alarmed = yield* native(() =>
          store.fetch("https://fixture.invalid/clocked-alarm?now=" + owner.now)
        );

        expect(alarmed.status).toBe(204);

        const changed = yield* readSenderChange(protocol, credential.access_token);

        expect(changed).toHaveLength(1);

        const announcement = yield* Schema.decodeUnknownEffect(
          Notice.cases.SupportedSendersChanged
        )(changed[0]?.notice);

        expect(announcement.revision).toBe(filter.revision);
        expect(announcement.criteria).toBe(filter.criteria);
      })
  );

  test.effect(
    "a failed supported-senders-changed staging leaves the revision unannounced so the next alarm retries and stages exactly one Notice",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, credential } = yield* nativeGrantWithScopes(
          ["read", "write"],
          oauthEmailPlatform
        );

        const protocol = protocolFor(runtime);
        const setup = yield* setupForwarding(protocol, credential.access_token);
        const { filter } = setup.result.structuredContent.data;

        yield* owner.exec(
          "UPDATE forwarding_addresses SET announced_filter_revision='senders-00000000'"
        );
        yield* owner.exec(
          "CREATE TRIGGER fail_sender_notice BEFORE INSERT ON notices WHEN NEW.kind='SupportedSendersChanged' BEGIN SELECT RAISE(ABORT,'injected staging failure'); END"
        );

        const store = (yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(alice.user);

        const fireAlarm = (): Effect.Effect<number> =>
          Effect.tryPromise(() =>
            store.fetch("https://fixture.invalid/clocked-alarm?now=" + owner.now)
          ).pipe(
            Effect.map((fired) => fired.status),
            Effect.catch(() => Effect.succeed(0))
          );

        const crashed = yield* fireAlarm();
        expect(crashed).not.toBe(204);

        expect(
          yield* owner.exec(
            "SELECT announced_filter_revision FROM forwarding_addresses WHERE user_id=?",
            alice.user
          )
        ).toEqual([{ announced_filter_revision: "senders-00000000" }]);
        expect(
          yield* owner.exec(
            "SELECT count(*) AS n FROM notices WHERE kind='SupportedSendersChanged'"
          )
        ).toEqual([{ n: 0 }]);

        yield* owner.exec("DROP TRIGGER fail_sender_notice");
        expect(yield* fireAlarm()).toBe(204);

        expect(
          yield* owner.exec(
            "SELECT announced_filter_revision FROM forwarding_addresses WHERE user_id=?",
            alice.user
          )
        ).toEqual([{ announced_filter_revision: filter.revision }]);
        expect(
          yield* owner.exec(
            "SELECT count(*) AS n FROM notices WHERE kind='SupportedSendersChanged'"
          )
        ).toEqual([{ n: 1 }]);

        expect(yield* fireAlarm()).toBe(204);

        expect(
          yield* owner.exec(
            "SELECT count(*) AS n FROM notices WHERE kind='SupportedSendersChanged'"
          )
        ).toEqual([{ n: 1 }]);
      })
  );
});
