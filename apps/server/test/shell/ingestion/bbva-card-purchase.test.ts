import { NotificationEmailInterpretation } from "~/shell/ingestion/contract";
import { assert, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";
import { CapturedInterpretationContext } from "~/core/interpretation-evidence/contract";
import { encodeMoneyAmount } from "~/core/_shared/money";
import { readNotificationEmail } from "~/shell/ingestion/operations";

const context = Schema.decodeSync(CapturedInterpretationContext)({
  serviceMarket: "CO",
  locale: "es-CO",
  timeZone: "America/Bogota",
});

type TestEmail = Readonly<{
  subject: string;
  text: Option.Option<string>;
  html: Option.Option<string>;
  createdAt: string;
}>;

const interpretContent = (
  input: Readonly<{ content: TestEmail; context: CapturedInterpretationContext }>
): Effect.Effect<NotificationEmailInterpretation> =>
  Effect.succeed(
    readNotificationEmail({
      email: {
        subject: Option.some(input.content.subject),
        text: input.content.text,
        html: input.content.html,
        receivedAt: DateTime.makeUnsafe(input.content.createdAt),
      },
      context: input.context,
    })
  );

const readFixture = (name: string): Effect.Effect<string> =>
  Effect.tryPromise(() =>
    Bun.file(
      new URL(
        `../../../src/shell/ingestion/internal/email-interpretation/formats/${name}/fixtures/positive.synthetic.html`,
        import.meta.url
      )
    ).text()
  ).pipe(Effect.orDie);

const interpret = (html: string): Effect.Effect<NotificationEmailInterpretation> =>
  interpretContent({
    content: {
      subject: "Compra Exitosa",
      html: Option.some(html),
      text: Option.none(),
      createdAt: "2026-01-20T12:00:00Z",
    },
    context,
  });

it.effect("interprets a BBVA card purchase as an expense without retaining card digits", () =>
  Effect.gen(function* () {
    const purchase = yield* interpret(yield* readFixture("bbva-card-purchase"));

    assert(Predicate.isTagged(purchase, "Interpreted"));
    expect(purchase.evidence.formatId).toBe("bbva-card-purchase");
    expect(purchase.evidence.revision).toBe("bbva-card-purchase-v2");
    expect(purchase.evidence.currencyBasis).toBe("format-cop-default-v1");
    expect(purchase.evidence.accountHints).toEqual({
      cardLastFour: Option.none(),
      accountLastFour: Option.none(),
      instrumentLabel: Option.none(),
    });
    expect(encodeMoneyAmount(purchase.extraction.money.amount)).toBe("36900");
    expect(purchase.extraction.money.currency).toBe("COP");
    expect(purchase.extraction.direction).toBe("outflow");
    expect(purchase.extraction.counterparty).toEqual(Option.some("Comercio ficticio*dl"));
    expect(DateTime.formatIso(purchase.extraction.occurredAt)).toBe("2026-01-19T23:45:00.000Z");
  })
);

type Replacement = readonly [search: string, replacement: string];

const expectInvalid = (replacements: ReadonlyArray<Replacement>): Effect.Effect<void> =>
  Effect.gen(function* () {
    const html = yield* readFixture("bbva-card-purchase");

    yield* Effect.forEach(
      replacements,
      ([search, replacement]) =>
        Effect.gen(function* () {
          expect(html).toContain(search);
          expect(yield* interpret(html.replace(search, replacement))).toEqual(
            NotificationEmailInterpretation.NeedsReview({ reason: "invalid-format" })
          );
        }),
      { discard: true }
    );
  });

const otherValue = "<li><span><span><b>Valor:</b>&nbsp;$12,000.00</span></span></li>";

it.effect("sends ambiguous BBVA card purchase amounts to review", () =>
  expectInvalid([
    ["</ul>", `${otherValue}</ul>`],
    ["<ul>", `<ul>${otherValue}`],
    ["</ul>", "</ul><table><tr><td>Valor:</td><td>$12,000.00</td></tr></table>"],
    ["$36,900.00", "$36,900.00 $12,000.00"],
    ["$36,900.00", "$36.900,00"],
    ["$36,900.00", "$36,900.005"],
    ["$36,900.00", "COP USD 36,900.00"],
  ])
);

it.effect("sends BBVA card purchases with missing or malformed fields to review", () =>
  expectInvalid([
    ["&nbsp;$36,900.00", ""],
    ["<b>Valor:</b>", ""],
    ["&nbsp;2026-01-19", ""],
    ["2026-01-19", "19/01/2026"],
    ["2026-01-19", "2026-02-30"],
    ["&nbsp;18:45", ""],
    ["18:45", "6:45 p. m."],
    ["&nbsp;Comercio ficticio*dl", ""],
    ["&nbsp;*0056", ""],
    ["*0056", "*56"],
    ["*0056", "0056"],
    ["Detalles de la operaci&oacute;n:", ""],
    ["encuentras el comprobante", "encuentras el resumen"],
    ["*0056", "*4111111111111111"],
  ])
);

it.effect("keeps BBVA PSE recognition and fails closed against competing formats", () =>
  Effect.gen(function* () {
    const purchase = yield* readFixture("bbva-card-purchase");
    const pse = yield* readFixture("bbva-pse");
    const rappicard = yield* readFixture("rappicard-purchase");

    const psePayment = yield* interpret(pse);
    assert(Predicate.isTagged(psePayment, "Interpreted"));
    expect(psePayment.evidence.formatId).toBe("bbva-pse");
    expect(psePayment.evidence.accountHints.accountLastFour).toEqual(Option.some("0012"));

    const pseRow = "<table><tr><td>Tipo de transacci&oacute;n:</td><td>Pago PSE</td></tr></table>";

    yield* Effect.forEach(
      [
        purchase.replace("</ul>", `</ul>${pseRow}`),
        pse.replace("</table>", "</table><p>Tarjeta terminada en: *0056</p>"),
        `${purchase}${rappicard}`,
      ],
      (competing) =>
        Effect.gen(function* () {
          expect((yield* interpret(competing))._tag).toBe("NeedsReview");
        }),
      { discard: true }
    );
  })
);
