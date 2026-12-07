import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schema } from "effect";
import { expect } from "vitest";
import { IanaTimeZone } from "../../src/core/_shared/context";
import { decideInsightDelivery, deliveryWindowOf } from "../../src/core/insights/operations";
import { trialPeriodEndingLeadMs } from "../../src/core/notices/operations";
import { type InboundContent, inboundWith } from "../signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";

const secret = "callback-fixture-secret";

const caller = "CO.TrialEnding";

const dayMs = 86_400_000;

const linkTemplate = "fidy_provider_link_reminder";

const trialEndingTemplate = "fidy_trial_period_ending";

const Recorded = Schema.Array(Schema.Struct({ id: Schema.String }));

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const dayAt = (start: number, days: number, time: string): number =>
  DateTime.toEpochMillis(
    DateTime.makeUnsafe(
      DateTime.formatIsoDate(DateTime.makeUnsafe(start + days * dayMs)) + "T" + time + "Z"
    )
  );

const firstDeliveryInstant = (due: number, expiresAt: number, timeZone: IanaTimeZone): number => {
  const window = deliveryWindowOf(
    decideInsightDelivery({
      now: DateTime.makeUnsafe(due),
      scheduledAt: DateTime.makeUnsafe(due),
      expiresAt: DateTime.makeUnsafe(expiresAt),
      timeZone,
    })
  );

  return window.status === "deferred" ? window.until : due;
};

const TrialStanding = Schema.Array(
  Schema.Struct({ trial_ends_at_ms: Schema.Int, time_zone: IanaTimeZone })
);

const signedUpUser = Effect.fn(function* () {
  const runtime = yield* (yield* nativeHostedPlatform)();

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const start = yield* Clock.currentTimeMillis;

  const hola = yield* inboundWith(runtime, {
    caller,
    secret,
    content: { type: "text", text: { body: "Hola" } },
    occurredMs: start,
  });

  yield* native(() => hola.arrayBuffer());

  const [invitation] = yield* Schema.decodeUnknownEffect(Recorded)(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
    )
  );

  if (invitation === undefined) return yield* Effect.die("Missing invitation");

  const accepted = yield* inboundWith(runtime, {
    caller,
    secret,
    content: acepto,
    reply: invitation.id,
    occurredMs: start + 2000,
  });

  yield* native(() => accepted.arrayBuffer());

  const [route] = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ user_id: Schema.String }))
  )(yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes")));

  if (route === undefined) return yield* Effect.die("Missing WhatsApp-created User");

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
  );

  const user = (yield* native(() =>
    runtime.getDurableObjectNamespace("USER_STORE", "core")
  )).getByName(route.user_id);

  const alarmAt = Effect.fn(function* (instant: number) {
    const response = yield* native(() =>
      user.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
    );

    expect(response.status).toBe(204);
  });

  const templates = Effect.fn(function* () {
    return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/templates").then((reply) => reply.json())
      )
    );
  });

  return { start, store, alarmAt, templates };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "sends the linking template once, inside the delivery window, in the last three days of the TrialPeriod",
    () =>
      Effect.gen(function* () {
        const { start, store, alarmAt, templates } = yield* signedUpUser();

        yield* alarmAt(dayAt(start, 2, "15:00:00"));
        expect(yield* templates()).toEqual([]);

        yield* alarmAt(dayAt(start, 5, "05:00:00"));
        expect(yield* templates()).toEqual([]);

        yield* alarmAt(dayAt(start, 5, "15:00:00"));
        expect(yield* templates()).toEqual([linkTemplate]);

        yield* alarmAt(dayAt(start, 5, "15:05:00"));

        const [trial] = yield* Schema.decodeUnknownEffect(TrialStanding)(
          yield* native(() => store.exec("SELECT trial_ends_at_ms,time_zone FROM users"))
        );

        if (trial === undefined) return yield* Effect.die("Missing TrialPeriod");

        const due = trial.trial_ends_at_ms - trialPeriodEndingLeadMs;

        yield* alarmAt(firstDeliveryInstant(due, trial.trial_ends_at_ms, trial.time_zone));
        expect(yield* templates()).toEqual([linkTemplate, trialEndingTemplate]);
      })
  );
  test.effect("skips a WhatsApp-only User who linked Google or Microsoft meanwhile", () =>
    Effect.gen(function* () {
      const { start, store, alarmAt, templates } = yield* signedUpUser();

      yield* native(() =>
        store.exec(
          "INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) SELECT 'https://accounts.google.com','linked-subject',id,'linked@example.com',? FROM users",
          start
        )
      );

      yield* alarmAt(dayAt(start, 5, "15:00:00"));
      expect(yield* templates()).toEqual([]);
    })
  );
  test.effect("skips a WhatsApp-only User who already pays for a Subscription", () =>
    Effect.gen(function* () {
      const { start, store, alarmAt, templates } = yield* signedUpUser();

      yield* native(() =>
        store.exec("INSERT INTO subscriptions(id,user_id) SELECT 'subscription',id FROM users")
      );
      yield* native(() =>
        store.exec(
          "INSERT INTO payment_sources(id,subscription_id,method,wompi_environment,wompi_source_id) VALUES ('source','subscription','card','sandbox',78001)"
        )
      );
      yield* native(() =>
        store.exec(
          "INSERT INTO billing_attempts(id,subscription_id,payment_source_id,paid_starts_at_ms,paid_ends_at_ms,wompi_environment) VALUES ('settled','subscription','source',?,?,'sandbox')",
          start + 1000,
          start + 30 * dayMs
        )
      );
      yield* native(() =>
        store.exec(
          "UPDATE subscriptions SET current_paid_attempt_id='settled' WHERE id='subscription'"
        )
      );

      yield* alarmAt(dayAt(start, 5, "15:00:00"));
      yield* alarmAt(dayAt(start, 6, "15:00:00"));
      expect(yield* templates()).toEqual([]);
    })
  );
});
