import { NodeFileSystem } from "@effect/platform-node";
import { assert, expect, it } from "@effect/vitest";
import { DateTime, Effect, FileSystem, Option, Predicate, Schema } from "effect";
import { encodeMoneyAmount } from "~/core/_shared/money";
import { CapturedInterpretationContext } from "~/core/interpretation-evidence/contract";
import { AccountHints } from "~/core/transactions/contract";
import { readNotificationEmail } from "~/shell/ingestion/operations";

const formatsRoot = new URL(
  "../../../src/shell/ingestion/internal/email-interpretation/formats/",
  import.meta.url
).pathname;

const Expected = Schema.fromJsonString(
  Schema.Struct({
    formatId: Schema.String,
    revision: Schema.String,
    amount: Schema.String,
    currency: Schema.String,
    occurredAt: Schema.String,
    counterparty: Schema.NullOr(Schema.String),
    accountHints: AccountHints,
  })
);

const context = Schema.decodeSync(CapturedInterpretationContext)({
  serviceMarket: "CO",
  locale: "es-CO",
  timeZone: "America/Bogota",
});

const readFixture = Effect.fn(function* (format: string) {
  const fs = yield* FileSystem.FileSystem;
  const fixture = `${formatsRoot}${format}/fixtures/positive.synthetic`;
  const html = yield* fs.readFileString(`${fixture}.html`);

  const expected = yield* Schema.decodeEffect(Expected)(
    yield* fs.readFileString(`${fixture}.expected.json`)
  );

  const read = readNotificationEmail({
    email: {
      subject: Option.some("Notificación"),
      text: Option.none(),
      html: Option.some(html),
      receivedAt: DateTime.makeUnsafe("2026-01-20T12:00:00Z"),
    },
    context,
  });

  assert(Predicate.isTagged(read, "Interpreted"));

  return {
    actual: {
      formatId: read.evidence.formatId,
      revision: read.evidence.revision,
      amount: encodeMoneyAmount(read.extraction.money.amount),
      currency: read.extraction.money.currency,
      direction: read.extraction.direction,
      occurredAt: DateTime.formatIso(read.extraction.occurredAt),
      counterparty: Option.getOrNull(read.extraction.counterparty),
      accountHints: read.evidence.accountHints,
    },
    expected: { ...expected, direction: "outflow" },
  };
});

it.layer(NodeFileSystem.layer)((test) => {
  test.effect(
    "reads every format's fixture as its expected expense with no other format claiming it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const formats = yield* fs.readDirectory(formatsRoot);
        expect(formats.length).toBeGreaterThan(0);

        const results = yield* Effect.forEach(formats, readFixture);

        expect(results.map(({ actual }) => actual)).toEqual(
          results.map(({ expected }) => expected)
        );
      })
  );
});
