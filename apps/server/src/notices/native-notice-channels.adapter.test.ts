import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { alice } from "~/test-support/financial-user-store.test-fixture";
import {
  forwardingJourney,
  manualForward,
  whatsAppContact,
  whatsAppMessages,
} from "~/test-support/forwarding-journey.test-fixture";
import {
  additionalGrant,
  nativeGrantWithScopes,
  protocolFor,
} from "~/test-support/native-grant.test-fixture";
import { native, nativeHostedPlatform } from "~/test-support/user-store.test-fixture";

const dayMs = 86_400_000;

const manualForwardNotice = (receipt: string, text: string): string =>
  '{"_tag":"ManualForwardOutcome","receipt":"' + receipt + '","text":"' + text + '"}';

const ToolReply = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});

const OutcomeRows = Schema.Array(
  Schema.Struct({
    outcome: Schema.NullOr(Schema.String),
    seen_ms: Schema.NullOr(Schema.Int),
    started_ms: Schema.NullOr(Schema.Int),
  })
);

const DeliveryRows = Schema.Array(Schema.Struct({ state: Schema.String }));

const hostedSetup = Effect.gen(function* () {
  const grant = yield* nativeGrantWithScopes(["read", "write"], nativeHostedPlatform);
  const { runtime, owner } = grant;

  const ns = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
  const target = ns.getByName(alice.user);

  yield* native(() => target.fetch("https://fixture.invalid/hold-alarm"));

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const acceptSend = Effect.fn(function* () {
    const armed = yield* native(() => provider.fetch("https://fixture.invalid/kapso-accept"));
    expect(armed.status).toBe(204);
  });

  const portfolio = "123456789012345",
    bsuid = "CO.13491208655302741918",
    endpoint = "8444555566667";

  const now = yield* Clock.currentTimeMillis;

  yield* owner.exec(
    "UPDATE users SET whatsapp_portfolio_id=?,whatsapp_bsuid=?,whatsapp_endpoint=?,whatsapp_verified_at_ms=? WHERE id=?",
    portfolio,
    bsuid,
    endpoint,
    now,
    alice.user
  );
  yield* native(() =>
    owner.directory.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES(?,?,?,'setup',1)",
      portfolio,
      bsuid,
      alice.user
    )
  );

  const insertNotice = Effect.fn(function* (id: string, stagedMs: number) {
    yield* owner.exec(
      "INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,started_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      id,
      alice.user,
      "ManualForwardOutcome",
      "receipt-" + id,
      manualForwardNotice(id, "Registré $36.900 en Comercio (Restaurantes)."),
      id,
      stagedMs,
      stagedMs,
      stagedMs + dayMs,
      stagedMs + 7 * dayMs,
      stagedMs,
      null
    );
  });

  const alarm = Effect.fn(function* (instant: number) {
    const response = yield* native(() =>
      target.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
    );

    expect(response.status).toBe(204);
  });

  const notices = Effect.fn(function* () {
    return yield* Schema.decodeUnknownEffect(OutcomeRows)(
      yield* owner.exec(
        "SELECT outcome,seen_ms,started_ms FROM notices WHERE kind='ManualForwardOutcome'"
      )
    );
  });

  const deliveries = Effect.fn(function* () {
    return yield* Schema.decodeUnknownEffect(DeliveryRows)(
      yield* owner.exec("SELECT state FROM whatsapp_deliveries WHERE family='notice'")
    );
  });

  const listNotices = Effect.fn(function* (bearer: string = grant.credential.access_token) {
    const protocol = protocolFor(runtime);

    const response = yield* protocol(bearer, "tools/call", {
      name: "notices.listNotices",
      args: {},
    });

    expect(response.status).toBe(200);

    const reply = yield* Schema.decodeUnknownEffect(ToolReply)(
      yield* native(() => response.json())
    );

    return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(
      yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Json }))(
        reply.result.structuredContent
      ).pipe(Effect.map(({ data }) => data))
    );
  });

  const readAndMarkSeen = Effect.fn(function* (bearer: string = grant.credential.access_token) {
    const listed = yield* listNotices(bearer);

    const ids = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ id: Schema.String }))
    )(listed);

    if (ids.length === 0) return listed;

    const protocol = protocolFor(runtime);

    const response = yield* protocol(bearer, "tools/call", {
      name: "notices.markNoticesSeen",
      args: { payload: { ids: ids.map(({ id }) => id) } },
    });

    expect(response.status).toBe(200);
    yield* native(() => response.text());

    return listed;
  });

  return {
    ...grant,
    runtime,
    owner,
    now,
    insertNotice,
    alarm,
    notices,
    deliveries,
    listNotices,
    readAndMarkSeen,
    acceptSend,
  };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "a Notice an agent read before its WhatsApp send started is not sent on WhatsApp",
    () =>
      Effect.gen(function* () {
        const { now, insertNotice, alarm, notices, deliveries, readAndMarkSeen } =
          yield* hostedSetup;

        yield* insertNotice("10000000-0000-4000-8000-0000000000c1", now - 1000);

        expect(yield* readAndMarkSeen()).toHaveLength(1);
        yield* alarm(now + 1000);

        const [row] = yield* notices();
        expect(row?.outcome).toBe("withdrawn");
        expect(yield* deliveries()).toEqual([]);
      })
  );

  test.effect(
    "a read-only agent acknowledges a Notice for every channel before its WhatsApp send started",
    () =>
      Effect.gen(function* () {
        const {
          runtime,
          now,
          insertNotice,
          alarm,
          notices,
          deliveries,
          listNotices,
          readAndMarkSeen,
        } = yield* hostedSetup;

        const reader = yield* additionalGrant(runtime, ["read"]);
        const other = yield* additionalGrant(runtime, ["read"]);

        yield* insertNotice("10000000-0000-4000-8000-0000000000c4", now - 1000);

        expect(yield* readAndMarkSeen(reader.credential.access_token)).toHaveLength(1);

        const acknowledged = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ seenAt: Schema.NullOr(Schema.String) }))
        )(yield* listNotices(other.credential.access_token));

        expect(acknowledged).toHaveLength(1);
        expect(acknowledged[0]?.seenAt).not.toBeNull();

        yield* alarm(now + 1000);

        const [row] = yield* notices();
        expect(row?.outcome).toBe("withdrawn");
        expect(yield* deliveries()).toEqual([]);
      })
  );

  test.effect("a Notice delivered on WhatsApp is marked seen and is no longer new for agents", () =>
    Effect.gen(function* () {
      const { now, insertNotice, alarm, notices, deliveries, listNotices, acceptSend } =
        yield* hostedSetup;

      yield* insertNotice("10000000-0000-4000-8000-0000000000c2", now - 1000);
      yield* acceptSend();
      yield* alarm(now + 1000);

      const [row] = yield* notices();
      expect(row?.outcome).toBe("accepted");
      expect(row?.seen_ms).not.toBeNull();
      expect(yield* deliveries()).toEqual([{ state: "accepted" }]);

      const listed = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ seenAt: Schema.NullOr(Schema.String) }))
      )(yield* listNotices());

      expect(listed).toHaveLength(1);
      expect(listed[0]?.seenAt).not.toBeNull();
    })
  );

  test.effect("a started send is unaffected by an agent reading the Notice", () =>
    Effect.gen(function* () {
      const { now, insertNotice, alarm, notices, readAndMarkSeen, owner } = yield* hostedSetup;

      yield* insertNotice("10000000-0000-4000-8000-0000000000c3", now - 1000);
      yield* owner.exec(
        "UPDATE notices SET started_ms=? WHERE id=?",
        now - 500,
        "10000000-0000-4000-8000-0000000000c3"
      );

      expect(yield* readAndMarkSeen()).toHaveLength(1);
      yield* alarm(now + 1000);

      const [row] = yield* notices();
      expect(row?.outcome).toBe("ambiguous");
    })
  );

  test.effect(
    "the Email Worker handler produces a Manual forward Notice that reaches WhatsApp delivery",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney([
          { confidence: "confident", category: "Restaurantes" },
        ]);

        yield* whatsAppContact(owner, runtime);

        expect(
          yield* send(
            manualForward({
              to: recipient,
              quotedSender: "BBVA@bbvanet.com.co",
              html: "<table><tr><td><div>A continuaci&oacute;n encuentras el comprobante.</div><ul><li><b>Valor:</b>&nbsp;$36,900.00</li></ul></td></tr></table>",
            })
          )
        ).toBe(204);

        const settled = yield* owner
          .exec("SELECT kind,outcome FROM notices WHERE outcome IS NOT NULL")
          .pipe(
            Effect.filterOrFail(
              (rows) => rows.length >= 1,
              () => "pending" as const
            ),
            Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
          );

        const [row] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ kind: Schema.String, outcome: Schema.String }))
        )(settled);

        expect(row?.kind).toBe("ManualForwardOutcome");
        expect((yield* whatsAppMessages(runtime)).length).toBeGreaterThan(0);
      })
  );
});
