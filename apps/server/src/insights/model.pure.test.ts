import { expect, it } from "@effect/vitest";
import { BigDecimal, DateTime, Equal, Result, Schema, SchemaIssue } from "effect";
import {
  DeliveryEvidenceInput,
  InsightDeliveryDecision,
  InsightEvent,
  InsightGenerationInput,
  ProactivityMessageRole,
  ReminderCadence,
  ReminderStanding,
} from "./model.pure";

const Standing = ReminderStanding.pipe(Schema.toTaggedUnion("_tag")).cases;

const Delivery = InsightDeliveryDecision.pipe(Schema.toTaggedUnion("_tag")).cases;

type InsightOccurrenceInput = typeof InsightEvent.Encoded;

type MoneyGroupInput = InsightOccurrenceInput["moneyGroups"][number];

const occurrence = (overrides: Partial<InsightOccurrenceInput> = {}): InsightOccurrenceInput => ({
  id: "f1d1a000-0000-4000-8000-000000000101",
  kind: "weekly-summary",
  scheduleId: "f1d1a000-0000-4000-8000-000000000201",
  scheduleVersion: 2,
  serviceMarket: "CO",
  locale: "es-CO",
  timeZone: "America/Bogota",
  scheduledAt: "2026-08-09T23:00:00Z",
  moneyGroups: [
    {
      currency: "COP",
      inflow: { amount: "2000000", currency: "COP" },
      outflow: { amount: "850000", currency: "COP" },
    },
    {
      currency: "USD",
      inflow: { amount: "0", currency: "USD" },
      outflow: { amount: "24.5", currency: "USD" },
    },
  ],
  lifecycleState: "pending",
  ...overrides,
});

it("accepts every proactive message role and rejects an unknown role", () => {
  for (const role of [
    "budget-threshold",
    "manual-entry-reminder",
    "budget-offer",
    "recurring-offer",
    "reminder-offer",
    "reminder-question",
    "new-recurring-series",
  ]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(ProactivityMessageRole)(role))).toBe(true);
  }

  expect(
    Result.isFailure(Schema.decodeUnknownResult(ProactivityMessageRole)("weekly-summary"))
  ).toBe(true);
});

it("decodes a generated occurrence with deterministic Currency groups", () => {
  const event = Schema.decodeSync(InsightEvent)(occurrence());

  expect(event.scheduleVersion).toBe(2);
  expect(event.moneyGroups).toHaveLength(2);
  expect(event.moneyGroups[0]?.currency).toBe("COP");
  expect(event.moneyGroups[1]?.currency).toBe("USD");
  expect(
    Equal.equals(event.moneyGroups[1]?.outflow.amount, BigDecimal.fromStringUnsafe("24.5"))
  ).toBe(true);
});

it("bounds persisted delivery evidence fields", () => {
  const decode = Schema.decodeUnknownResult(DeliveryEvidenceInput);

  const evidence = {
    sentAt: "2026-08-09T23:00:08Z",
    channel: "c".repeat(32),
    provider: "p".repeat(64),
    providerMessageId: "m".repeat(256),
  };

  expect(Result.isSuccess(decode(evidence))).toBe(true);

  for (const field of ["channel", "provider", "providerMessageId"] as const) {
    expect(Result.isFailure(decode({ ...evidence, [field]: `${evidence[field]}x` }))).toBe(true);
  }
});

it("rejects schedule revision zero", () => {
  expect(
    Result.isFailure(Schema.decodeResult(InsightEvent)(occurrence({ scheduleVersion: 0 })))
  ).toBe(true);
});

it("rejects Currency groups that are duplicated or out of alphabetic order", () => {
  const groups = occurrence().moneyGroups;

  const unordered = Schema.decodeResult(InsightEvent)(
    occurrence({ moneyGroups: [...groups].reverse() })
  );

  expect(Result.isFailure(unordered)).toBe(true);
  expect(
    Result.isFailure(unordered)
      ? SchemaIssue.makeFormatterStandardSchemaV1()(unordered.failure.issue).issues[0]?.path
      : undefined
  ).toEqual(["moneyGroups", 1, "currency"]);
  expect(
    Result.isFailure(
      Schema.decodeResult(InsightEvent)(occurrence({ moneyGroups: [...groups, ...groups] }))
    )
  ).toBe(true);
});

it("rejects inflow or outflow Money whose Currency disagrees with its group", () => {
  const mismatches = [
    {
      currency: "COP",
      inflow: { amount: "1", currency: "USD" },
      outflow: { amount: "2", currency: "COP" },
    },
    {
      currency: "COP",
      inflow: { amount: "1", currency: "COP" },
      outflow: { amount: "2", currency: "USD" },
    },
  ] satisfies ReadonlyArray<MoneyGroupInput>;

  for (const [index, mismatch] of mismatches.entries()) {
    const result = Schema.decodeResult(InsightEvent)(occurrence({ moneyGroups: [mismatch] }));
    expect(Result.isFailure(result)).toBe(true);
    expect(
      Result.isFailure(result)
        ? SchemaIssue.makeFormatterStandardSchemaV1()(result.failure.issue).issues[0]?.path
        : undefined
    ).toEqual(["moneyGroups", 0, index === 0 ? "inflow" : "outflow", "currency"]);
  }
});

it("accepts generation facts before the operation assigns identity and lifecycle", () => {
  const { id: _, lifecycleState: __, ...input } = occurrence();
  const decoded = Schema.decodeSync(InsightGenerationInput)(input);
  expect(Schema.encodeSync(InsightGenerationInput)(decoded)).toEqual({
    ...input,
    scheduledAt: "2026-08-09T23:00:00.000Z",
  });
});

it("roundtrips persisted reminder standing without mixing attention states", () => {
  const encodeStanding = Schema.encodeSync(ReminderStanding);

  for (const value of [
    Standing.Attentive.make({ unanswered: 0 }),
    Standing.Attentive.make({ unanswered: 2 }),
    Standing.QuestionPending.make({ unanswered: 3 }),
    Standing.QuestionDelivered.make({ unanswered: 3 }),
    Standing.QuestionDelivered.make({ unanswered: 4 }),
    Standing.Paused.make({
      unanswered: 5,
      pausedAt: DateTime.makeUnsafe("2026-08-09T23:00:00.000Z"),
    }),
  ].map((standing) => encodeStanding(standing))) {
    expect(Schema.encodeSync(ReminderStanding)(Schema.decodeSync(ReminderStanding)(value))).toEqual(
      value
    );
  }

  expect(
    Schema.decodeUnknownOption(ReminderStanding)({
      ...encodeStanding(Standing.Attentive.make({ unanswered: 2 })),
      unanswered: 3,
    })._tag
  ).toBe("None");
  expect(
    Schema.decodeUnknownOption(ReminderStanding)({
      ...encodeStanding(Standing.QuestionDelivered.make({ unanswered: 4 })),
      unanswered: 5,
    })._tag
  ).toBe("None");
});

it("roundtrips reminder instructions and temporal delivery decisions", () => {
  for (const value of [
    { kind: "daily" },
    { kind: "weekdays" },
    { kind: "every-three-days", anchorDate: "2026-08-09" },
    { kind: "weekly", weekday: 6 },
  ]) {
    expect(
      Schema.encodeSync(ReminderCadence)(Schema.decodeUnknownSync(ReminderCadence)(value))
    ).toEqual(value);
  }

  for (const value of [
    Delivery.Ready.make({}),
    Delivery.Expired.make({}),
    Delivery.Deferred.make({ nextEligibleAt: DateTime.makeUnsafe("2026-08-10T14:00:00.000Z") }),
  ].map((decision) => Schema.encodeSync(InsightDeliveryDecision)(decision))) {
    expect(
      Schema.encodeSync(InsightDeliveryDecision)(Schema.decodeSync(InsightDeliveryDecision)(value))
    ).toEqual(value);
  }
});

it("rejects all-zero Currency groups as meaningless persisted data", () => {
  expect(
    Result.isFailure(
      Schema.decodeResult(InsightEvent)(
        occurrence({
          moneyGroups: [
            {
              currency: "COP",
              inflow: { amount: "0", currency: "COP" },
              outflow: { amount: "0", currency: "COP" },
            },
          ],
        })
      )
    )
  ).toBe(true);
});

it("exports an anchored reminder date pattern for structured-output validators", () => {
  expect(Schema.toJsonSchemaDocument(ReminderCadence).definitions.ReminderAnchorDate).toMatchObject(
    { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }
  );
});
