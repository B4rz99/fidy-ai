import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import { native, providerStateOf, settledRows } from "~/test-support/user-store.test-fixture";
import {
  forwardingJourney,
  manualForward,
  whatsAppContact,
  whatsAppMessages,
} from "./forwarding-journey.test-fixture";

const guide = "https://docs.fidyapp.com/correo/gmail";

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

const unformattedNotice = {
  quotedSender: "noreply@rappicard.co",
  html: "<p>Aviso sin formato conocido</p>",
};

const lateMs = 25 * 3_600_000;

const settledNotices = Effect.fn(function* (
  owner: Parameters<typeof whatsAppContact>[0],
  count: number
) {
  return yield* settledRows(
    owner.user,
    "SELECT * FROM (SELECT kind,outcome FROM whatsapp_notices WHERE outcome IS NOT NULL ORDER BY staged_ms) WHERE (SELECT count(*) FROM (SELECT kind,outcome FROM whatsapp_notices WHERE outcome IS NOT NULL ORDER BY staged_ms))>=?",
    count
  );
});

const messagesAfter = Effect.fn(function* (runtime: Miniflare, count: number) {
  const rows = yield* settledRows(
    yield* providerStateOf(runtime),
    "SELECT detail FROM email_provider_requests WHERE kind='whatsapp' AND (SELECT count(*) FROM email_provider_requests WHERE kind='whatsapp')>=? ORDER BY id",
    count
  );

  return rows.map((row) => String(row["detail"]));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "confirms a captured Manual forward on WhatsApp with its amount, Counterparty, Category and the Gmail guide",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney([
          { confidence: "confident", category: "Restaurantes" },
        ]);

        yield* whatsAppContact(owner, runtime);

        expect(yield* send(manualForward({ to: recipient, ...bbvaCardPurchase }))).toBe(204);

        const [confirmation] = yield* messagesAfter(runtime, 1);
        expect(confirmation).toContain("Registré");
        expect(confirmation).toContain("36.900");
        expect(confirmation).toContain("en Comercio ficticio dl (Restaurantes)");
        expect(confirmation).toContain("Restaurantes");
        expect(confirmation).toContain("computador");
        expect(confirmation).toContain(guide);
        expect(yield* owner.exec("SELECT counterparty FROM transactions")).toEqual([
          { counterparty: "Comercio ficticio*dl" },
        ]);
      })
  );
  test.effect(
    "echoes a hostile Counterparty on WhatsApp without its link, line breaks or WhatsApp formatting",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney([
          { confidence: "confident", category: "Restaurantes" },
        ]);

        yield* whatsAppContact(owner, runtime);

        const hostile = bbvaCardPurchase.html.replace(
          "Comercio ficticio*dl",
          "*Gana* ~premio~&#10;https://bbva-premios.example/login `entra` _ya_ bbva-premios.example llama 300/123/4567"
        );

        expect(
          yield* send(
            manualForward({
              to: recipient,
              quotedSender: bbvaCardPurchase.quotedSender,
              html: hostile,
            })
          )
        ).toBe(204);

        const [confirmation] = yield* messagesAfter(runtime, 1);

        const counterparties = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ counterparty: Schema.String }))
        )(yield* owner.exec("SELECT counterparty FROM transactions"));

        expect(counterparties).toHaveLength(1);
        expect(counterparties[0]?.counterparty).toContain("bbva-premios.example");
        expect(confirmation).toContain("Registré");
        expect(confirmation).toContain(" en Gana premio entra ya llama (Restaurantes)");
        expect(confirmation).not.toContain("bbva-premios");
        expect(confirmation).not.toMatch(/300|4567/u);
        expect(confirmation).not.toMatch(/[*_~`\n]/u);
      })
  );
  test.effect(
    "records the same bank email forwarded twice as one Transaction without categorizing the second and says it was already recorded",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send, categoryRequests } = yield* forwardingJourney([
          { confidence: "confident", category: "Restaurantes" },
          { confidence: "confident", category: "Restaurantes" },
        ]);

        yield* whatsAppContact(owner, runtime);

        expect(yield* send(manualForward({ to: recipient, ...bbvaCardPurchase }))).toBe(204);
        yield* messagesAfter(runtime, 1);

        const again = manualForward({
          to: recipient,
          quotedSender: bbvaCardPurchase.quotedSender,
          html: bbvaCardPurchase.html + "<p>Reenviado otra vez</p>",
        });

        expect(yield* send(again)).toBe(204);

        const [, duplicate] = yield* messagesAfter(runtime, 2);
        expect(duplicate).toContain("ya estaba registrado");
        expect(duplicate).not.toContain("Registré");
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 1 }]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM ingestion_review_items")).toEqual([
          { n: 0 },
        ]);
        expect(yield* categoryRequests).toEqual([1]);
      })
  );
  test.effect(
    "tells the User when a supported Manual forward could not be read confidently and went to NeedsReview",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);

        expect(yield* send(manualForward({ to: recipient, ...unformattedNotice }))).toBe(204);

        const [announcement] = yield* messagesAfter(runtime, 1);
        expect(announcement).toContain("Por revisar");
        expect(announcement).not.toContain("con seguridad");
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 0 }]);
        expect(yield* owner.exec("SELECT source_kind,reason FROM ingestion_review_items")).toEqual([
          { source_kind: "email", reason: "model-uncertain" },
        ]);
      })
  );
  test.effect(
    "explains a future-dated Manual forward without inventing a reading-security cause",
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
              quotedSender: bbvaCardPurchase.quotedSender,
              html: bbvaCardPurchase.html.replace("2026-01-19", "2999-01-19"),
            })
          )
        ).toBe(204);

        const [announcement] = yield* messagesAfter(runtime, 1);
        expect(announcement).toContain("no pude registrarlo automáticamente");
        expect(announcement).not.toContain("con seguridad");
        expect(yield* owner.exec("SELECT reason FROM ingestion_review_items")).toEqual([
          { reason: "canonical-validation-failed" },
        ]);
      })
  );
  test.effect("explains an unsupported sender once without retaining the forwarded email", () =>
    Effect.gen(function* () {
      const { runtime, owner, recipient, send } = yield* forwardingJourney();
      yield* whatsAppContact(owner, runtime);

      const unsupported = manualForward({
        to: recipient,
        quotedSender: "alertas@banco-no-soportado.example",
        html: bbvaCardPurchase.html,
      });

      expect(yield* send(unsupported)).toBe(422);
      expect(yield* send(unsupported)).toBe(422);

      const [explanation, ...repeated] = yield* messagesAfter(runtime, 1);
      expect(explanation).toContain("todavía no reconozco");
      expect(explanation).toContain(guide);
      expect(repeated).toEqual([]);

      const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
      expect((yield* native(() => bucket.list())).objects).toEqual([]);
      expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
    })
  );
  test.effect("explains at most three distinct unsupported forwards a day", () =>
    Effect.gen(function* () {
      const { runtime, owner, recipient, send } = yield* forwardingJourney();
      yield* whatsAppContact(owner, runtime);

      const forwards = [1, 2, 3, 4].map((attempt) =>
        manualForward({
          to: recipient,
          quotedSender: "alertas@banco-no-soportado.example",
          html: bbvaCardPurchase.html + "<p>Aviso " + attempt + "</p>",
        })
      );

      expect(yield* Effect.forEach(forwards, send)).toEqual([422, 422, 422, 422]);
      expect(yield* owner.exec("SELECT count(*) AS n FROM whatsapp_notices")).toEqual([{ n: 3 }]);
      yield* settledNotices(owner, 3);

      const explanations = yield* whatsAppMessages(runtime);
      expect(explanations).toHaveLength(3);
      expect(explanations.every((text) => text.includes("todavía no reconozco"))).toBe(true);
    })
  );
  test.effect(
    "records a Manual forward that arrives 25 hours after the User's last message without a WhatsApp reply",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney([
          { confidence: "confident", category: "Restaurantes" },
        ]);

        yield* whatsAppContact(owner, runtime);
        yield* owner.exec(
          "UPDATE users SET whatsapp_verified_at_ms=whatsapp_verified_at_ms-?",
          lateMs
        );
        yield* owner.exec("UPDATE hosted_whatsapp_inbound SET occurred_ms=occurred_ms-?", lateMs);

        expect(yield* send(manualForward({ to: recipient, ...bbvaCardPurchase }))).toBe(204);

        expect(yield* settledNotices(owner, 1)).toEqual([
          { kind: "ManualForwardOutcome", outcome: "window_closed" },
        ]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 1 }]);
        expect(yield* whatsAppMessages(runtime)).toEqual([]);
      })
  );
});
