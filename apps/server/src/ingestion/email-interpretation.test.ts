import { NotificationEmailInterpretation } from "./declarations";
import { assert, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";
import { CapturedInterpretationContext } from "~/interpretation-evidence/model.pure";
import { encodeMoneyAmount } from "~/kernel/money.pure";
import { readNotificationEmail } from "./operations";
import { readModelSafeText } from "./model.pure";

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

const fixtureUrl = (name: string): URL =>
  new URL(
    `./internal/email-interpretation/formats/${name}/fixtures/positive.synthetic.html`,
    import.meta.url
  );

const interpretFixture = Effect.fn(function* (name: string) {
  const html = yield* Effect.tryPromise(() => Bun.file(fixtureUrl(name)).text()).pipe(Effect.orDie);

  return yield* interpretContent({
    content: {
      subject: "Untrusted subject",
      html: Option.some(html),
      text: Option.none(),
      createdAt: "2026-01-18T12:00:00Z",
    },
    context,
  });
});

it.effect(
  "interprets each evidenced format through one interface with local immutable evidence",
  () =>
    Effect.gen(function* () {
      const davibank = yield* interpretFixture("davibank-card");
      assert(Predicate.isTagged(davibank, "Interpreted"));
      expect(davibank.evidence).toMatchObject({
        formatId: "davibank-card",
        revision: "davibank-card-v2",
        currencyBasis: "format-cop-default-v1",
      });
      expect(encodeMoneyAmount(davibank.extraction.money.amount)).toBe("12500");
      expect(davibank.extraction.money.currency).toBe("COP");
      expect(davibank.extraction.direction).toBe("outflow");
      expect(davibank.extraction.counterparty).toEqual(Option.some("COMERCIO FICTICIO"));
      expect(davibank.evidence.accountHints.instrumentLabel).toEqual(Option.some("visa oro"));
      expect(DateTime.formatIso(davibank.extraction.occurredAt)).toBe("2026-01-15T15:15:30.000Z");

      const bbva = yield* interpretFixture("bbva-pse");
      assert(Predicate.isTagged(bbva, "Interpreted"));
      expect(bbva.evidence.formatId).toBe("bbva-pse");
      expect(bbva.evidence.accountHints.accountLastFour).toEqual(Option.some("0012"));
      expect(bbva.evidence.accountHints.cardLastFour).toEqual(Option.none());
      expect(encodeMoneyAmount(bbva.extraction.money.amount)).toBe("125000");
      expect(bbva.extraction.counterparty).toEqual(Option.some("ESTABLECIMIENTO FICTICIO"));

      const rappicard = yield* interpretFixture("rappicard-purchase");
      assert(Predicate.isTagged(rappicard, "Interpreted"));
      expect(rappicard.evidence.formatId).toBe("rappicard-purchase");
      expect(rappicard.evidence.accountHints.cardLastFour).toEqual(Option.some("0034"));
      expect(rappicard.evidence.accountHints.instrumentLabel).toEqual(Option.some("rappicard"));
      expect(encodeMoneyAmount(rappicard.extraction.money.amount)).toBe("42500");
      expect(rappicard.extraction.counterparty).toEqual(Option.some("TIENDA FICTICIA"));
    })
);

it.effect("uses explicit Currency and rejects conflicting Currency or unsafe suffix fields", () =>
  Effect.gen(function* () {
    const html = yield* Effect.tryPromise(() =>
      Bun.file(fixtureUrl("rappicard-purchase")).text()
    ).pipe(Effect.orDie);

    const interpret = (
      source: string,
      subject: Option.Option<string> = Option.none(),
      text: Option.Option<string> = Option.none()
    ): Effect.Effect<NotificationEmailInterpretation> => {
      const content = {
        subject: Option.getOrElse(subject, () => "Untrusted subject"),
        html: Option.some(source),
        text,
        createdAt: "2026-01-18T12:00:00Z",
      };

      return interpretContent({
        content,
        context,
      });
    };

    const explicit = yield* interpret(html.replace("$42.500", "USD 42.500"));
    assert(Predicate.isTagged(explicit, "Interpreted"));
    expect(explicit.extraction.money.currency).toBe("USD");
    expect(explicit.evidence.currencyBasis).toBe("explicit");

    expect((yield* interpret(html.replace("$42.500", "COP USD 42.500")))._tag).toBe("NeedsReview");

    const withCurrencyRow = (value: string): string =>
      html.replace("</table>", `<tr><td>Currency</td><td>${value}</td></tr></table>`);

    const rowExplicit = yield* interpret(withCurrencyRow("USD"));
    assert(Predicate.isTagged(rowExplicit, "Interpreted"));
    expect(rowExplicit.extraction.money.currency).toBe("USD");
    expect(rowExplicit.evidence.currencyBasis).toBe("explicit");

    expect((yield* interpret(withCurrencyRow("COP USD")))._tag).toBe("NeedsReview");
    expect((yield* interpret(withCurrencyRow("USD €")))._tag).toBe("NeedsReview");
    expect((yield* interpret(withCurrencyRow("US$")))._tag).toBe("NeedsReview");
    expect((yield* interpret(withCurrencyRow("dólares")))._tag).toBe("NeedsReview");
    expect(
      (yield* interpret(
        withCurrencyRow("USD").replace("</table>", "<tr><td>Moneda</td><td>USD</td></tr></table>")
      ))._tag
    ).toBe("NeedsReview");
    expect(
      (yield* interpret(
        html.replace("</table>", "<tr><td>Monto</td><td>$42.500</td></tr></table>")
      ))._tag
    ).toBe("NeedsReview");
    expect((yield* interpret(html.replace("654321", "pago pse")))._tag).toBe("Interpreted");

    const completeNumber = "4111111111111111";

    expect(yield* interpret(html.replace("*0034", `*${completeNumber}`))).toEqual(
      NotificationEmailInterpretation.NeedsReview({ reason: "invalid-format" })
    );

    yield* Effect.forEach(
      [
        interpret(html.replace("TIENDA FICTICIA", completeNumber)),
        interpret(html.replace("654321", completeNumber)),
        interpret(html, Option.some(completeNumber)),
        interpret(html, Option.none(), Option.some(completeNumber)),
        interpret(html.replace("<body>", `<body data-reference="${completeNumber}">`)),
        interpret(html.replace("TIENDA FICTICIA", "1234 5678 9012")),
        interpret(html.replace("TIENDA FICTICIA", "411111-111111-1111")),
        interpret(html.replace("TIENDA FICTICIA", "４１１１１１１１１１１１１１１１")),
      ],
      (removed) =>
        Effect.gen(function* () {
          const outcome = yield* removed;
          assert(Predicate.isTagged(outcome, "Interpreted"));
          expect(encodeMoneyAmount(outcome.extraction.money.amount)).toBe("42500");
          expect(outcome.evidence.accountHints.cardLastFour).toEqual(Option.some("0034"));
        }),
      { discard: true }
    );
  })
);

it.effect(
  "redacts unknown material for the model, ignores unrendered content and fails closed for image-only, ambiguous and invisible material",
  () =>
    Effect.gen(function* () {
      const make = (html: string): Effect.Effect<NotificationEmailInterpretation> =>
        interpretContent({
          content: {
            subject: "Untrusted subject",
            html: Option.some(html),
            text: Option.none(),
            createdAt: "2026-01-18T12:00:00Z",
          },
          context,
        });

      const unknown = yield* make(
        "<p>Compra con tarjeta 4111 1111 1111 1111 de la cuenta 0012345678901 en TIENDA FICTICIA</p>"
      );

      assert(Predicate.isTagged(unknown, "Unrecognized"));
      expect(readModelSafeText(unknown.modelInput.text)).toBe(
        "Untrusted subject Compra con tarjeta [número retirado] de la cuenta [número retirado] en TIENDA FICTICIA"
      );

      const davibank = yield* Effect.tryPromise(() =>
        Bun.file(fixtureUrl("davibank-card")).text()
      ).pipe(Effect.orDie);

      const rappicard = yield* Effect.tryPromise(() =>
        Bun.file(fixtureUrl("rappicard-purchase")).text()
      ).pipe(Effect.orDie);

      expect(yield* make(`${davibank}${rappicard}`)).toMatchObject(
        NotificationEmailInterpretation.NeedsReview({ reason: "ambiguous-format" })
      );

      const imageOnly = yield* interpretContent({
        content: {
          subject: "Untrusted subject",
          html: Option.none(),
          text: Option.none(),
          createdAt: "2026-01-18T12:00:00Z",
        },
        context,
      });

      expect(imageOnly).toMatchObject(
        NotificationEmailInterpretation.NeedsReview({ reason: "unsupported-content" })
      );

      const deeplyNested = `<table><tr><td>${"<div>".repeat(20_000)}x${"</div>".repeat(
        20_000
      )}</td><td>value</td></tr></table>`;

      expect(yield* make(deeplyNested)).toMatchObject(
        NotificationEmailInterpretation.NeedsReview({ reason: "unsupported-content" })
      );

      yield* Effect.forEach(
        [
          rappicard.replace("<body>", "<body><style>.monto { display: none }</style>"),
          rappicard.replace(
            "</table>",
            '</table><table style="display:none"><tr><td>Monto</td><td>$1</td></tr></table>'
          ),
          rappicard.replace("</table>", "</table><p hidden>pago pse davibank</p>"),
        ],
        (unrendered) =>
          Effect.gen(function* () {
            const outcome = yield* make(unrendered);
            assert(Predicate.isTagged(outcome, "Interpreted"));
            expect(encodeMoneyAmount(outcome.extraction.money.amount)).toBe("42500");
          }),
        { discard: true }
      );

      yield* Effect.forEach(
        [
          rappicard.replace("<body>", "<body hidden>"),
          rappicard.replace("<body>", '<body style="display: none">'),
          rappicard.replace("<body>", '<body aria-hidden="true">'),
        ],
        (hidden) =>
          Effect.gen(function* () {
            expect(yield* make(hidden)).toMatchObject(
              NotificationEmailInterpretation.NeedsReview({ reason: "unsupported-content" })
            );
          }),
        { discard: true }
      );
    })
);

it.effect(
  "removes complete numbers split by non-breaking hyphens, dashes, slashes, underscores or NBSP before any model sees them",
  () =>
    Effect.gen(function* () {
      const make = (
        subject: string,
        html: string
      ): Effect.Effect<NotificationEmailInterpretation> =>
        interpretContent({
          content: {
            subject,
            html: Option.some(html),
            text: Option.none(),
            createdAt: "2026-01-18T12:00:00Z",
          },
          context,
        });

      const subject = "Cargo 5500 0000 0000 0004";

      const separated =
        "Tarjeta 4111‑1111‑1111‑1111, cuenta 4000–0000–0000–0002, " +
        "destino 4242—4242—4242—4242, ref 3782/822463/10005, id 6011_0000_0000_0004, " +
        "espaciada 3530 - 1113 - 3330 - 0000, cuenta 0123 / 4567 / 8901";

      const unknown = yield* make(subject, `<p>${separated}</p>`);
      assert(Predicate.isTagged(unknown, "Unrecognized"));
      expect(readModelSafeText(unknown.modelInput.text)).toBe(
        "Cargo [número retirado] Tarjeta [número retirado], cuenta [número retirado], " +
          "destino [número retirado], ref [número retirado], id [número retirado], " +
          "espaciada [número retirado], cuenta [número retirado]"
      );

      const rappicard = yield* Effect.tryPromise(() =>
        Bun.file(fixtureUrl("rappicard-purchase")).text()
      ).pipe(Effect.orDie);

      const known = yield* make(
        subject,
        rappicard.replace("</table>", `</table><p>${separated}</p>`)
      );

      assert(Predicate.isTagged(known, "Interpreted"));
      expect(readModelSafeText(known.description)).toContain("Cargo [número retirado] ");
      expect(readModelSafeText(known.description)).toContain("2026-01-17 14:30:20");
      expect(readModelSafeText(known.description)).not.toMatch(
        /4111|4000|4242|3782|6011|5500|3530|8901/u
      );
    })
);

const textOnly = (text: string): Effect.Effect<NotificationEmailInterpretation> =>
  interpretContent({
    content: {
      subject: "Untrusted subject",
      html: Option.none(),
      text: Option.some(text),
      createdAt: "2026-01-18T12:00:00Z",
    },
    context,
  });

it.effect(
  "reads a text-only email through the same formats, then hands an unformatted one to the model",
  () =>
    Effect.gen(function* () {
      const bbva = yield* textOnly(
        [
          "A continuación encuentras el comprobante de la transacción que realizaste.",
          "Detalles de la operación:",
          "Tarjeta terminada en: *0056",
          "Fecha de la operación: 2026-01-19",
          "Establecimiento: Comercio <ficticio>",
          "Valor: $36,900.00",
          "Hora: 18:45",
        ].join("\n")
      );

      assert(Predicate.isTagged(bbva, "Interpreted"));
      expect(bbva.evidence.formatId).toBe("bbva-card-purchase");
      expect(encodeMoneyAmount(bbva.extraction.money.amount)).toBe("36900");
      expect(bbva.extraction.counterparty).toEqual(Option.some("Comercio <ficticio>"));

      const unformatted = yield* textOnly("Compra aprobada por 12.500 en Tienda de prueba");
      assert(Predicate.isTagged(unformatted, "Unrecognized"));
      expect(readModelSafeText(unformatted.modelInput.text)).toContain(
        "Compra aprobada por 12.500 en Tienda de prueba"
      );
    })
);

it.effect("leaves markup that reopens or nests too many elements for the User to review", () =>
  Effect.gen(function* () {
    const interpretHidden = (markup: string): Effect.Effect<NotificationEmailInterpretation> =>
      interpretContent({
        content: {
          subject: "Untrusted subject",
          html: Option.some(`Compra aprobada<div hidden>${markup}</div>`),
          text: Option.none(),
          createdAt: "2026-01-18T12:00:00Z",
        },
        context,
      });

    const unclosed = Array.from({ length: 100 }, (_, index) => `<b x${index}>`).join("");

    expect((yield* interpretHidden(`<p>${unclosed}${"<p>x".repeat(39)}`))._tag).toBe(
      "Unrecognized"
    );
    expect((yield* interpretHidden("<div>".repeat(500)))._tag).toBe("Unrecognized");

    yield* Effect.forEach(
      [`<p>${unclosed}${"<p>x".repeat(41)}`, "<div>".repeat(520)],
      (markup) =>
        Effect.gen(function* () {
          expect(yield* interpretHidden(markup)).toEqual(
            NotificationEmailInterpretation.NeedsReview({ reason: "unsupported-content" })
          );
        }),
      { discard: true }
    );
  })
);
