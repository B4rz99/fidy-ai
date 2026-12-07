import deliveryWorker from "./email-worker";
import { admitPurge, caseDriver } from "../erasure-purge.test-fixture";
import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import {
  Array as Arr,
  Data,
  DateTime,
  Effect,
  Exit,
  Fiber,
  Predicate,
  Schedule,
  Schema,
} from "effect";
import { expect } from "vitest";
import { allowancePeriod } from "../../src/core/quotas/operations";
import { freeForwardedEmailCap } from "../../src/core/ingestion/contract";
import type {
  NotificationEmailCategoryOutput,
  NotificationEmailModelOutput,
} from "../../src/shell/ingestion/contract";
import { categoryIds } from "../../src/core/categories/contract";
import {
  type EmailCapacityCommand,
  directoryName,
  emailCapacityUrl,
  outstandingEmailLimit,
  retainedEmailLimit,
} from "../directory/contract";
import { alice, bob, seed } from "../financial-user-store.test-fixture";
import { native, nativeBillingPlatform, nativePurgePlatform } from "../user-store.test-fixture";

const CapacityCommandWire = Data.taggedEnum<typeof EmailCapacityCommand.Encoded>();

const decodeCapacityClaim = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    expires_at_ms: Schema.Int,
    capacity_slot: Schema.Int,
    capacity_generation: Schema.Int,
  })
);

const storedText = Schema.decodeUnknownSync(Schema.String);

const emailRecipient = Effect.fn(function* (runtime: Miniflare, subject: typeof alice) {
  const owner = yield* seed(runtime, subject, false);
  yield* owner.exec(
    "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('grant',?,'processing_grant',?)",
    subject.user,
    owner.now
  );

  const headers = {
    origin: "https://app.fidyapp.com",
    cookie: "__Host-fidy_session=" + subject.bearer,
    "Fidy-Session-Binding": subject.session,
  };

  const get = yield* native(() =>
    runtime.dispatchFetch("https://api.fidyapp.com/ingestion/email-forwarding", { headers })
  );

  const address = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      data: Schema.Struct({ address: Schema.Struct({ address: Schema.String }) }),
    })
  )(yield* native(() => get.json()));

  const { PRIVATE_EMAIL: worker } = yield* native(() =>
    runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
  );

  const recipient = address.data.address.address;
  const mime = manualForward({ to: recipient, ...unknownFormat });

  const send = (
    material = mime,
    to = recipient
  ): Effect.Effect<Awaited<ReturnType<typeof worker.fetch>>> =>
    native(() =>
      worker.fetch("https://fixture.invalid/", {
        method: "POST",
        headers: { "fidy-fixture-to": to },
        body: material,
      })
    );

  return {
    runtime,
    owner,
    send,
    mime,
    recipient,
  };
});

const davibankPurchase = {
  quotedSender: "DAVIbankInforma@davibank.com",
  html: `<p>DAVIbank te notifica que realizaste con tu tarjeta Visa Oro la siguiente transacción o compra recurrente:</p>
      <table><tr><td>Comercio</td><td>COMERCIO FICTICIO</td></tr><tr><td>Monto</td><td>12,500</td></tr><tr><td>Fecha</td><td>2026/01/15</td></tr><tr><td>Hora</td><td>10:15:30</td></tr></table>`,
};

const trackedLink = (text: string): string =>
  `<a href="https://links.correo.example.test/ls/click?upn=u001.9182736450918273645091827364509182736450-2B12345678901234" target="_blank" style="color:#1973b8">${text}</a>`;

const bbvaCardPurchase = {
  quotedSender: "BBVA@bbvanet.com.co",
  html: `<html><head><meta name="ROBOTS" content="NOINDEX, NOFOLLOW"><meta name="viewport" content="width=device-width, initial-scale=1"><style type="text/css">.ExternalClass {width: 100%;} table td {border-collapse: collapse;}</style><style type="text/css">@media only screen and (max-width: 480px) { .desktop {display: none !important;} .preheader {display: none;} }</style></head>
<body><table role="presentation" width="100%"><tr><td class="preheader">Si no puedes ver este correo ${trackedLink("accede a la versi&oacute;n Web")}</td></tr>
<tr><td><img src="https://links.correo.example.test/img/cn1234567890123456/logo.png" alt=""></td></tr>
<tr><td><span><b>Hola,</b></span><br><span><b>PERSONA DE EJEMPLO</b></span></td></tr>
<tr><td><b>Ref:76543210</b><div>En BBVA nos transformamos para poner en tus manos todas las oportunidades del mundo. A continuaci&oacute;n encuentras el comprobante de la transacci&oacute;n que realizaste.</div>
<div><b>Detalles de la operaci&oacute;n:</b></div><ul>
<li><b>Tarjeta terminada en:</b>&nbsp;*0056</li>
<li><b>Fecha de la operaci&oacute;n:</b>&nbsp;2026-01-19</li>
<li><b>Establecimiento:</b>&nbsp;Comercio ficticio*dl</li>
<li><b>Valor:</b>&nbsp;$36,900.00</li>
<li><b>Hora:</b>&nbsp;18:45</li></ul></td></tr>
<tr><td class="desktop" style="display:none">Valor: $1,000,000.00</td></tr>
<tr><td>Gracias por utilizar nuestros Canales Transaccionales. Si no eres el destinatario de este mensaje comun&iacute;cate con nosotros en los siguientes tel&eacute;fonos: Bogot&aacute;: 401 00 00 Medell&iacute;n: 493 83 00 L&iacute;nea nacional: 01 8000 912227</td></tr>
<tr><td>Estemos conectados: ${trackedLink("Facebook")} ${trackedLink("X")} L&iacute;nea BBVA 01 8000 912227 Entra a ${trackedLink("www.bbva.com.co")}</td></tr>
<tr><td>******************** AVISO LEGAL ************************** Este mensaje es solamente para la persona a la que va dirigido.</td></tr></table></body></html>`,
};

const forwardBoundary = "fidy-forward";

const unknownFormat = {
  quotedSender: "noreply@rappicard.co",
  html: "<p>Aviso sin formato conocido</p>",
};

const manualForward = ({
  to,
  quotedSender,
  html,
}: Readonly<{ to: string; quotedSender: string; html: string }>): string =>
  [
    "From: Persona <persona@example.com>",
    "To: " + to,
    "Subject: Fwd: Aviso",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${forwardBoundary}"`,
    "",
    "--" + forwardBoundary,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "---------- Forwarded message ---------",
    `From: Banco <${quotedSender}>`,
    "Date: Thu, 15 Jan 2026 at 10:15",
    "Subject: Aviso",
    "To: <persona@example.com>",
    "",
    "Aviso reenviado",
    "--" + forwardBoundary,
    "Content-Type: text/html; charset=utf-8",
    "",
    `<div dir="ltr"><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Banco</strong> <span dir="auto">&lt;<a href="mailto:${quotedSender}">${quotedSender}</a>&gt;</span><br>Date: Thu, 15 Jan 2026 at 10:15<br>Subject: Aviso<br>To: &lt;<a href="mailto:persona@example.com">persona@example.com</a>&gt;<br></div><br><br>${html}</div></div>`,
    "--" + forwardBoundary + "--",
    "",
  ].join("\r\n");

const textForward = ({
  to,
  quotedSender,
  text,
}: Readonly<{ to: string; quotedSender: string; text: string }>): string =>
  [
    "From: Persona <persona@example.com>",
    "To: " + to,
    "Subject: Fwd: Aviso",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "---------- Forwarded message ---------",
    `From: Banco <${quotedSender}>`,
    "Date: Thu, 15 Jan 2026 at 10:15",
    "Subject: Aviso",
    "To: <persona@example.com>",
    "",
    text,
    "",
  ].join("\r\n");

const emailJourney = Effect.fn(function* () {
  return yield* emailRecipient(yield* (yield* nativeBillingPlatform)(), alice);
});

const unformattedPurchase = {
  quotedSender: "noreply@rappicard.co",
  html: "<p>Registramos un consumo con la tarjeta 4111 1111 1111 1111 de la cuenta 0012345678901 por $45.900 en TIENDA FICTICIA el 15/01/2026 a las 10:15.</p>",
};

const confidentPurchase = {
  confidence: "confident",
  amount: "45900",
  currency: "COP",
  direction: "outflow",
  occurredAt: "2026-01-15T10:15:00-05:00",
  counterparty: "TIENDA FICTICIA",
} as const;

const modelJourney = Effect.fn(function* (
  reply: typeof NotificationEmailModelOutput.Encoded,
  categoryReplies: ReadonlyArray<typeof NotificationEmailCategoryOutput.Encoded>
) {
  const runtime = yield* (yield* nativeBillingPlatform)(undefined, [], {
    OPENAI_API_KEY: "fixture-openai",
    HOSTED_AI_MODEL: "gpt-6-luna",
  });

  const provider = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("wompi-fixture", "ProviderState", { name: "provider" })
  );

  yield* native(() =>
    provider.exec(
      "CREATE TABLE email_model_requests(body TEXT NOT NULL); CREATE TABLE email_model_replies(content TEXT NOT NULL)"
    )
  );
  yield* native(() =>
    provider.exec("INSERT INTO email_model_replies VALUES(?)", JSON.stringify(reply))
  );
  yield* native(() =>
    provider.exec(
      "CREATE TABLE category_model_requests(body TEXT NOT NULL); CREATE TABLE category_model_replies(content TEXT NOT NULL)"
    )
  );
  yield* Effect.forEach(categoryReplies, (categoryReply) =>
    native(() =>
      provider.exec("INSERT INTO category_model_replies VALUES(?)", JSON.stringify(categoryReply))
    )
  );

  const journey = yield* emailRecipient(runtime, alice);

  const settled = Effect.fn(function* (material: string) {
    expect((yield* journey.send(material)).status).toBe(204);

    return yield* journey.owner
      .exec(
        "SELECT r.outcome,c.id IS NOT NULL AS sampled,c.expires_at_ms=r.expires_at_ms AS retained FROM forwarded_email_receipts r LEFT JOIN ingest_sample_candidates c ON c.receipt_id=r.id"
      )
      .pipe(
        Effect.filterOrFail(
          (rows) => rows.length === 1 && rows[0]?.outcome !== null,
          () => "pending" as const
        ),
        Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
      );
  });

  const modelRequests = native(() => provider.exec("SELECT body FROM email_model_requests")).pipe(
    Effect.map((cursor) => Array.from(cursor, (row) => storedText(row.body)))
  );

  const categoryRequests = native(() =>
    provider.exec("SELECT body FROM category_model_requests")
  ).pipe(Effect.map((cursor) => Array.from(cursor, (row) => storedText(row.body))));

  return { ...journey, settled, modelRequests, categoryRequests };
});

const fixtureControl = Effect.fn(function* (
  user: ReturnType<Awaited<ReturnType<Miniflare["getDurableObjectNamespace"]>>["getByName"]>,
  path: string
) {
  return yield* native(() => user.fetch("https://fixture.invalid/" + path, { method: "POST" }));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "uses only native Email Routing events on the Email Worker while User alarms own retained work",
    () =>
      Effect.sync(() => {
        expect(Object.keys(deliveryWorker)).toEqual(["email"]);
      })
  );
  test.effect(
    "erasure waits for an issued R2 create, releases the claimed Directory slot and clears native KV and alarm",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativePurgePlatform)();
        const journey = yield* emailRecipient(runtime, alice);

        const user = (yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(alice.user);

        const cases = yield* caseDriver(runtime);
        yield* fixtureControl(user, "hold-original");
        const sending = yield* journey.send().pipe(Effect.forkScoped);

        const [writer] = yield* journey.owner
          .exec("SELECT nonce,object_key FROM original_writers")
          .pipe(
            Effect.repeat({
              until: (rows) => rows.length === 1,
              times: 60,
              schedule: Schedule.spaced("30 millis"),
            })
          );

        const key = yield* Schema.decodeUnknownEffect(Schema.String)(writer?.object_key);
        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        expect(yield* native(() => bucket.head(key))).toBeNull();
        expect((yield* admitPurge(runtime)).status).toBe(202);

        yield* Effect.forEach(
          Arr.range(1, 4),
          Effect.fnUntraced(function* () {
            expect(yield* cases.step()).toBe("Draining");
          }),
          { discard: true }
        );
        yield* fixtureControl(user, "release-original");
        const sent = yield* Fiber.await(sending);
        expect(Exit.isFailure(sent) || sent.value.status !== 204).toBe(true);

        const phase = yield* cases
          .step()
          .pipe(Effect.repeat({ until: (value) => value === "ExternalPending", times: 12 }));

        expect(phase).toBe("ExternalPending");
        expect(yield* native(() => bucket.head(key))).toBeNull();
        expect(
          yield* native(() =>
            journey.owner.directory.exec(
              "SELECT receipt FROM email_capacity_slots WHERE receipt IS NOT NULL"
            )
          )
        ).toEqual([]);
        const physical = yield* fixtureControl(user, "storage");
        expect(yield* native(() => physical.json())).toEqual({ keys: 0, alarm: null });
      })
  );
  test.effect(
    "observing an exact R2 nonce settles a lost original reply before its placeholder is replaced",
    () =>
      Effect.gen(function* () {
        const { owner, send } = yield* emailJourney();
        yield* owner.exec(
          "CREATE TRIGGER lose_original_reply BEFORE DELETE ON original_writers BEGIN SELECT RAISE(ABORT,'fixture'); END"
        );
        expect((yield* Effect.exit(send()))._tag).toBe("Failure");
        expect((yield* owner.exec("SELECT nonce FROM original_writers")).length).toBe(1);
        yield* owner.exec("DROP TRIGGER lose_original_reply");
        expect((yield* send()).status).toBe(204);
        expect(yield* owner.exec("SELECT nonce FROM original_writers")).toEqual([]);
      })
  );
  test.effect(
    "refuses unsupported and unproven senders, and its local part at fidyapp.com, without retaining any material",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, send, recipient } = yield* emailJourney();

        const direct =
          "From: DAVIbank <DAVIbankInforma@davibank.com>\r\nTo: " +
          recipient +
          "\r\nSubject: Compra\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" +
          davibankPurchase.html;

        const unsupported = manualForward({
          ...unknownFormat,
          to: recipient,
          quotedSender: "alertas@banco-ficticio.example",
        });

        expect((yield* send(unsupported)).status).toBe(422);
        expect((yield* send(direct)).status).toBe(422);
        const apex = recipient.replace("@fidymail.com", "@fidyapp.com");
        expect(apex).toMatch(/@fidyapp\.com$/u);
        expect((yield* send(manualForward({ ...davibankPurchase, to: apex }), apex)).status).toBe(
          422
        );

        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        expect((yield* native(() => bucket.list())).objects).toEqual([]);
        expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
        expect(
          yield* native(() =>
            owner.directory.exec("SELECT slot FROM email_capacity_slots WHERE receipt IS NOT NULL")
          )
        ).toEqual([]);
      })
  );
  test.effect(
    "a Manual forward of a supported sender stages exactly once, holds its unknown format for review, enforces its original 90-day deadline and refuses delayed work",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, send, mime } = yield* emailJourney();
        expect((yield* send()).status).toBe(204);
        expect((yield* send()).status).toBe(204);

        const rows = yield* owner
          .exec(
            "SELECT id,object_key,expires_at_ms-received_at_ms AS retained,outcome FROM forwarded_email_receipts"
          )
          .pipe(
            Effect.filterOrFail(
              (rows) => rows[0]?.outcome === "needs-review",
              () => "waiting" as const
            ),
            Effect.retry({ times: 60, schedule: Schedule.spaced("50 millis") })
          );

        expect(rows).toHaveLength(1);
        expect(rows[0]?.retained).toBe(7776000000);
        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        const object = yield* native(() => bucket.get(storedText(rows[0]?.object_key)));

        if (object === null) return yield* Effect.die("Expected private email");
        expect(yield* native(() => object.text())).toBe(mime);

        const own = yield* owner.exec(
          "SELECT id,evidence_expires_at_ms FROM ingestion_review_items"
        );

        expect(own).toHaveLength(1);
        yield* owner.exec(
          "UPDATE forwarded_email_receipts SET received_at_ms=0,expires_at_ms=7776000000,outcome=NULL"
        );
        const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
        expect(
          (yield* native(() =>
            users.getByName(alice.user).fetch("https://coordinator.internal/forwarded-email-work", {
              method: "POST",
              body: JSON.stringify({ receiptId: rows[0]?.id, userId: alice.user }),
            })
          )).ok
        ).toBe(true);
        expect((yield* send()).status).toBe(422);

        const [expired] = yield* owner.exec(
          "SELECT outcome,expires_at_ms FROM forwarded_email_receipts"
        );

        expect(expired?.expires_at_ms).toBe(7776000000);
        expect([null, "needs-review"]).toContain(expired?.outcome);
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 0 }]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM ingestion_review_items")).toEqual([
          { n: 1 },
        ]);
      })
  );
  test.effect(
    "reclaims the final fleet Email slot without admitting concurrent or stale claims",
    () =>
      Effect.gen(function* () {
        const first = yield* emailJourney();
        const second = yield* emailRecipient(first.runtime, bob);
        const directory = first.owner.directory;
        const expiry = first.owner.now + 86400000;
        yield* native(() =>
          directory.exec(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO email_capacity_slots SELECT i,1,'fixture-'||i,?,CASE WHEN i<? THEN 'outstanding' ELSE 'retained' END FROM n",
            retainedEmailLimit - 1,
            expiry,
            outstandingEmailLimit
          )
        );

        yield* Effect.forEach(
          [first, second],
          Effect.fnUntraced(function* (recipient) {
            yield* recipient.owner.exec(
              "CREATE TRIGGER stop_claim_ack BEFORE UPDATE OF capacity_claimed ON forwarded_email_receipts WHEN NEW.capacity_claimed=1 BEGIN SELECT RAISE(ABORT,'fixture'); END"
            );
          }),
          { discard: true }
        );

        const attempts = yield* Effect.all(
          [Effect.exit(first.send()), Effect.exit(second.send())],
          { concurrency: 2 }
        );

        expect(attempts.filter((item) => Exit.isFailure(item))).toHaveLength(1);
        const admitted = Exit.isFailure(attempts[0]) ? first : second;
        const refused = admitted === first ? second : first;
        const refusal = attempts.find((item) => Exit.isSuccess(item));
        expect(Predicate.isTagged(refusal, "Success") && refusal.value.status).toBe(422);

        const [claim] = yield* admitted.owner.exec(
          "SELECT id,expires_at_ms,capacity_slot,capacity_generation,capacity_claimed FROM forwarded_email_receipts WHERE state='storing'"
        );

        expect(claim).toMatchObject({ capacity_slot: retainedEmailLimit, capacity_claimed: 0 });
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT count(*) AS n FROM email_capacity_slots WHERE state='outstanding'"
            )
          )
        ).toEqual([{ n: outstandingEmailLimit }]);

        yield* Effect.forEach(
          [first, second],
          Effect.fnUntraced(function* (recipient) {
            yield* recipient.owner.exec("DROP TRIGGER stop_claim_ack");
          }),
          { discard: true }
        );

        expect((yield* admitted.send()).status).toBe(204);

        const ready = yield* admitted.owner
          .exec("SELECT capacity_settled,outcome FROM forwarded_email_receipts")
          .pipe(
            Effect.filterOrFail(
              (rows) => rows[0]?.capacity_settled === 1,
              () => "unsettled" as const
            ),
            Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
          );

        expect(ready).toEqual([{ capacity_settled: 1, outcome: "needs-review" }]);
        expect((yield* refused.send(refused.mime + "new")).status).toBe(422);
        yield* native(() =>
          directory.exec(
            "UPDATE email_capacity_slots SET expires_at_ms=0 WHERE slot=?",
            outstandingEmailLimit + 1
          )
        );
        yield* native(() =>
          directory.exec(
            "UPDATE email_capacity_slots SET state='outstanding' WHERE slot=?",
            outstandingEmailLimit
          )
        );
        expect((yield* refused.send(refused.mime + "outstanding-full")).status).toBe(422);
        yield* native(() =>
          directory.exec(
            "UPDATE email_capacity_slots SET state='retained' WHERE slot=?",
            outstandingEmailLimit
          )
        );
        expect((yield* refused.send(refused.mime + "next")).status).toBe(204);

        const ns = yield* native(() =>
          first.runtime.getDurableObjectNamespace("DIRECTORY", "core")
        );

        const target = decodeCapacityClaim(claim);

        const mutate = (
          action: "Claim" | "Release"
        ): Effect.Effect<Awaited<ReturnType<ReturnType<typeof ns.getByName>["fetch"]>>> =>
          native(() =>
            ns.getByName(directoryName).fetch(emailCapacityUrl, {
              method: "POST",
              body: JSON.stringify(
                CapacityCommandWire[action]({
                  slot: target.capacity_slot,
                  generation: target.capacity_generation,
                  receipt: target.id,
                  expires: target.expires_at_ms,
                })
              ),
            })
          );

        expect((yield* mutate("Release")).status).toBe(204);
        expect((yield* mutate("Release")).status).toBe(204);
        expect((yield* mutate("Claim")).status).toBe(409);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT slot FROM email_capacity_slots WHERE receipt=?",
              storedText(claim?.id)
            )
          )
        ).toEqual([]);
      })
  );
  test.effect(
    "resumes the exact deferred and dispatched Email after withdrawal while rejecting fresh material",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, send, mime } = yield* emailJourney();

        const period = DateTime.toEpochMillis(
          allowancePeriod(DateTime.makeUnsafe(owner.now)).startsAt
        );

        yield* owner.exec(
          "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO commercial_allowance_consumptions SELECT ?,'forwarded_email','fixture-'||i,?,?,1 FROM n",
          freeForwardedEmailCap,
          alice.user,
          period,
          owner.now
        );
        expect((yield* send()).status).toBe(204);

        const [deferred] = yield* owner.exec(
          "SELECT id,expires_at_ms FROM forwarded_email_receipts WHERE deferred_checked_at_ms IS NOT NULL AND outcome IS NULL"
        );

        expect(deferred).toBeDefined();
        yield* owner.exec(
          "INSERT INTO consent_history(id,user_id,record_type,grant_record_id,session_id,occurred_at_ms) VALUES('withdraw',?,'processing_withdrawal','grant',?,?)",
          alice.user,
          alice.session,
          owner.now
        );
        expect((yield* send(mime + "new")).status).toBe(422);
        yield* owner.exec(
          "DELETE FROM commercial_allowance_consumptions WHERE identity LIKE 'fixture-%'"
        );
        yield* owner.exec("UPDATE forwarded_email_receipts SET deferred_checked_at_ms=0");
        const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
        expect(
          (yield* native(() =>
            users
              .getByName(alice.user)
              .fetch("https://owner.internal/work/check", { method: "POST" })
          )).status
        ).toBe(204);

        const settled = yield* owner
          .exec(
            "SELECT id,expires_at_ms FROM forwarded_email_receipts WHERE dispatch_sent_at_ms IS NOT NULL AND outcome='needs-review'"
          )
          .pipe(
            Effect.filterOrFail(
              (rows) => rows.length === 1,
              () => "Unsettled Email" as const
            ),
            Effect.retry({ times: 60, schedule: Schedule.spaced("50 millis") })
          );

        expect(settled).toEqual([deferred]);
        expect(yield* owner.exec("SELECT email_receipt_id FROM ingestion_review_items")).toEqual([
          { email_receipt_id: deferred?.id },
        ]);
        expect(
          yield* owner.exec(
            "SELECT identity,units FROM commercial_allowance_consumptions WHERE allowance='forwarded_email'"
          )
        ).toEqual([{ identity: deferred?.id, units: 1 }]);
      })
  );
  test.effect("discards unadmitted Email bytes when Consent is withdrawn during staging", () =>
    Effect.gen(function* () {
      const { runtime, owner, send } = yield* emailJourney();
      yield* owner.exec(
        "CREATE TRIGGER stop_activation BEFORE UPDATE OF state ON forwarded_email_receipts WHEN NEW.state='queued' BEGIN SELECT RAISE(ABORT,'fixture'); END"
      );
      expect((yield* Effect.exit(send()))._tag).toBe("Failure");

      const [stage] = yield* owner.exec(
        "SELECT object_key FROM forwarded_email_receipts WHERE state='storing'"
      );

      const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
      const key = storedText(stage?.object_key);
      expect(yield* native(() => bucket.head(key))).not.toBeNull();
      yield* owner.exec("DROP TRIGGER stop_activation");
      yield* owner.exec(
        "INSERT INTO consent_history(id,user_id,record_type,grant_record_id,session_id,occurred_at_ms) VALUES('withdraw',?,'processing_withdrawal','grant',?,?)",
        alice.user,
        alice.session,
        owner.now
      );
      yield* owner.exec("UPDATE forwarded_email_receipts SET stage_checked_at_ms=0");
      const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
      expect(
        (yield* native(() =>
          users.getByName(alice.user).fetch("https://owner.internal/work/check", { method: "POST" })
        )).status
      ).toBe(204);
      yield* native(() => bucket.head(key)).pipe(
        Effect.filterOrFail(
          (head) => head === null,
          () => "Unadmitted Email retained" as const
        ),
        Effect.retry({ times: 60, schedule: Schedule.spaced("50 millis") })
      );
      expect(yield* owner.exec("SELECT id FROM ingestion_review_items")).toEqual([]);
      expect(yield* owner.exec("SELECT id FROM transactions")).toEqual([]);
      expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
    })
  );
  test.effect(
    "records one deterministic Email capture from a supported Manual forward and unapproved structural candidate, then erases the original and candidate",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, send, recipient } = yield* modelJourney(confidentPurchase, [
          { confidence: "confident", category: "Compras" },
        ]);

        const material = manualForward({ to: recipient, ...davibankPurchase });

        yield* owner.exec("UPDATE users SET time_zone='America/Lima' WHERE id=?", alice.user);
        yield* owner.exec(
          "CREATE TRIGGER stop_activation BEFORE UPDATE OF state ON forwarded_email_receipts WHEN NEW.state='queued' BEGIN SELECT RAISE(ABORT,'fixture'); END"
        );
        expect((yield* Effect.exit(send(material)))._tag).toBe("Failure");

        const [staged] = yield* owner.exec(
          "SELECT expires_at_ms,state,object_key FROM forwarded_email_receipts"
        );

        expect(staged?.state).toBe("storing");
        yield* owner.exec("DROP TRIGGER stop_activation");
        yield* owner.exec("UPDATE forwarded_email_receipts SET stage_checked_at_ms=0");

        const usersBefore = yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        );

        expect(
          (yield* native(() =>
            usersBefore
              .getByName(alice.user)
              .fetch("https://owner.internal/work/check", { method: "POST" })
          )).status
        ).toBe(204);

        const rows = yield* owner
          .exec(
            "SELECT r.id,r.object_key,r.expires_at_ms,c.structure,c.expires_at_ms AS candidate_expiry,c.revision FROM forwarded_email_receipts r JOIN ingest_sample_candidates c ON c.receipt_id=r.id"
          )
          .pipe(
            Effect.filterOrFail(
              (rows) => rows.length === 1,
              () => "pending" as const
            ),
            Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
          );

        const [row] = rows;

        if (row === undefined) return yield* Effect.die("Expected candidate");
        expect(row.candidate_expiry).toBe(row.expires_at_ms);
        expect(row.expires_at_ms).toBe(staged?.expires_at_ms);
        expect(row.revision).toBe(1);
        expect(storedText(row.structure)).not.toMatch(/FICTICIO|12500|example/u);
        expect(
          yield* owner.exec(
            "SELECT kind,time_zone,received_email_id FROM source_attestations WHERE user_id=?",
            alice.user
          )
        ).toEqual([
          { kind: "notification-email", time_zone: "America/Lima", received_email_id: row.id },
        ]);
        expect(
          yield* owner.exec("SELECT amount FROM transactions WHERE user_id=?", alice.user)
        ).toEqual([{ amount: "12500" }]);
        expect((yield* send(material)).status).toBe(204);
        yield* owner.exec(
          "INSERT INTO consent_history(id,user_id,record_type,grant_record_id,session_id,occurred_at_ms) VALUES('withdraw',?,'processing_withdrawal','grant',?,?)",
          alice.user,
          alice.session,
          owner.now
        );
        expect((yield* send(material + "new")).status).toBe(422);
        yield* owner.exec(
          "UPDATE forwarded_email_receipts SET received_at_ms=0,expires_at_ms=7776000000"
        );
        yield* owner.exec("UPDATE ingest_sample_candidates SET expires_at_ms=7776000000");
        const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));

        const check = yield* native(() =>
          users.getByName(alice.user).fetch("https://owner.internal/work/check", { method: "POST" })
        );

        expect(check.status).toBe(204);
        yield* owner.exec("SELECT state FROM forwarded_email_receipts").pipe(
          Effect.filterOrFail(
            (rows) => rows[0]?.state === "expired",
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );
        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        expect(yield* native(() => bucket.head(storedText(row.object_key)))).toBeNull();
        expect(yield* owner.exec("SELECT id FROM ingest_sample_candidates")).toEqual([]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 1 }]);
      })
  );
  test.effect(
    "a supported email without a format becomes a Transaction extracted by the model without complete card or account numbers, attested as model extraction and retained as an IngestSample",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled, modelRequests } = yield* modelJourney(
          confidentPurchase,
          [{ confidence: "confident", category: "Compras" }]
        );

        expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
          { outcome: "accepted", sampled: 1, retained: 1 },
        ]);
        expect(
          yield* owner.exec(
            "SELECT amount,currency,direction,counterparty,occurred_at_ms,category_id FROM transactions WHERE user_id=?",
            alice.user
          )
        ).toEqual([
          {
            amount: "45900",
            currency: "COP",
            direction: "outflow",
            counterparty: "TIENDA FICTICIA",
            occurred_at_ms: Date.parse("2026-01-15T15:15:00Z"),
            category_id: categoryIds.compras,
          },
        ]);

        const [attestation] = yield* owner.exec(
          "SELECT kind,interpretation_revision,interpretation_json FROM source_attestations WHERE user_id=?",
          alice.user
        );

        expect(attestation).toMatchObject({
          kind: "notification-email",
          interpretation_revision: "hosted-model-email-v1",
        });
        expect(
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
            attestation?.interpretation_json
          )
        ).toMatchObject({
          extractor: "hosted-model",
          model: "gpt-6-luna",
        });

        const requests = yield* modelRequests;
        expect(requests).toHaveLength(1);
        expect(requests[0]).toContain("TIENDA FICTICIA");
        expect(requests[0]).not.toMatch(/4111|0012345678901/u);
      })
  );
  test.effect(
    "retains a text-only supported email read by the model as a structural IngestSample without markup",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled } = yield* modelJourney(confidentPurchase, [
          { confidence: "confident", category: "Compras" },
        ]);

        expect(
          yield* settled(
            textForward({
              to: recipient,
              quotedSender: unformattedPurchase.quotedSender,
              text: "Registramos un consumo por $45.900 en TIENDA FICTICIA el 15/01/2026 a las 10:15.",
            })
          )
        ).toEqual([{ outcome: "accepted", sampled: 1, retained: 1 }]);
        expect(yield* owner.exec("SELECT structure FROM ingest_sample_candidates")).toEqual([
          { structure: '{"table":0,"tr":0,"td":0,"p":0,"span":0,"div":0}' },
        ]);
      })
  );
  test.effect(
    "without a matching keyword rule one non-reasoning model call chooses the Category from the active revision using only the Counterparty, amount and redacted description",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled, categoryRequests } = yield* modelJourney(
          confidentPurchase,
          [{ confidence: "confident", category: "Restaurantes" }]
        );

        expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
          { outcome: "accepted", sampled: 1, retained: 1 },
        ]);
        expect(yield* owner.exec("SELECT category_id,category_revision FROM transactions")).toEqual(
          [{ category_id: categoryIds.restaurantes, category_revision: "co-1" }]
        );

        const requests = yield* categoryRequests;
        expect(requests).toHaveLength(1);
        expect(requests[0]).toContain('"reasoning_effort":"none"');
        expect(requests[0]).toContain("TIENDA FICTICIA");
        expect(requests[0]).toContain("45900");
        expect(requests[0]).toContain("Retiros de efectivo");
        expect(requests[0]).not.toMatch(/4111|0012345678901/u);
        expect(requests[0]).not.toContain(alice.user);
      })
  );

  test.effect(
    "a keyword rule matching the Counterparty decides the Category without the model",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled, categoryRequests } = yield* modelJourney(
          confidentPurchase,
          [{ confidence: "confident", category: "Restaurantes" }]
        );

        yield* owner.exec("INSERT INTO categories VALUES (?,'Mercado',2)", categoryIds.mercado);
        yield* owner.exec(
          "INSERT INTO keyword_rules(id,user_id,keyword,category_id,category_revision,created_at_ms,updated_at_ms) VALUES ('20000000-0000-4000-8000-000000000001',?,'tienda ficticia',?,'co-1',1,1)",
          alice.user,
          categoryIds.mercado
        );

        expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
          { outcome: "accepted", sampled: 1, retained: 1 },
        ]);
        expect(yield* owner.exec("SELECT category_id FROM transactions")).toEqual([
          { category_id: categoryIds.mercado },
        ]);
        expect(yield* categoryRequests).toEqual([]);
      })
  );

  const uncategorizedCapture = Effect.fn(function* (
    categoryReplies: ReadonlyArray<typeof NotificationEmailCategoryOutput.Encoded>
  ) {
    const { owner, recipient, settled, categoryRequests } = yield* modelJourney(
      confidentPurchase,
      categoryReplies
    );

    expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
      { outcome: "needs-review", sampled: 1, retained: 1 },
    ]);
    const reviews = yield* owner.exec("SELECT reason,suggestions_json FROM ingestion_review_items");
    expect(reviews.map(({ reason }) => reason)).toEqual(["category-uncertain"]);
    expect(
      yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
        reviews[0]?.suggestions_json
      )
    ).toEqual({
      amount: "45900",
      currency: "COP",
      direction: "outflow",
      counterparty: "TIENDA FICTICIA",
      occurredAt: "2026-01-15T15:15:00.000Z",
      userProvidedFields: [],
    });
    expect(yield* owner.exec("SELECT id FROM transactions")).toEqual([]);
    expect(yield* categoryRequests).toHaveLength(1);
  });

  test.effect("a Category outside the active revision sends the capture to review", () =>
    uncategorizedCapture([{ confidence: "confident", category: "Mascotas" }])
  );
  test.effect("an uncertain Category sends the capture to review", () =>
    uncategorizedCapture([{ confidence: "uncertain", category: null }])
  );
  test.effect("a categorization provider failure sends the capture to review", () =>
    uncategorizedCapture([])
  );
  test.effect("shows an HTML-only original as readable text", () =>
    Effect.gen(function* () {
      const { runtime, owner, recipient, settled } = yield* modelJourney(confidentPurchase, []);

      const htmlOnly = manualForward({ to: recipient, ...unformattedPurchase }).replace(
        /--[^\r\n]+\r\nContent-Type: text\/plain[\s\S]*?(?=--[^\r\n]+\r\nContent-Type: text\/html)/u,
        ""
      );

      expect(yield* settled(htmlOnly)).toEqual([
        { outcome: "needs-review", sampled: 1, retained: 1 },
      ]);

      const [review] = yield* owner.exec("SELECT id FROM ingestion_review_items");
      const id = storedText(review?.id);

      const material = yield* native(() =>
        runtime.dispatchFetch(
          "https://api.fidyapp.com/ingestion/review-workspace/" + id + "/material",
          {
            headers: {
              origin: "https://app.fidyapp.com",
              cookie: "__Host-fidy_session=" + alice.bearer,
              "Fidy-Session-Binding": alice.session,
            },
          }
        )
      );

      const body = yield* native(() => material.text());
      expect(body).toContain("por $45.900 en TIENDA FICTICIA");
      expect(body).not.toContain("<p>");
    })
  );

  const reviewedModelOutput = Effect.fn(function* (
    reply: typeof NotificationEmailModelOutput.Encoded
  ) {
    const { owner, recipient, settled, categoryRequests } = yield* modelJourney(reply, []);

    expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
      { outcome: "needs-review", sampled: 1, retained: 1 },
    ]);
    expect(yield* owner.exec("SELECT reason FROM ingestion_review_items")).toEqual([
      { reason: "model-uncertain" },
    ]);
    expect(yield* owner.exec("SELECT id FROM transactions")).toEqual([]);
    expect(yield* categoryRequests).toEqual([]);
  });

  test.effect(
    "an uncertain model result leaves a supported email without a format for review and retains its IngestSample",
    () =>
      reviewedModelOutput({
        confidence: "uncertain",
        amount: null,
        currency: null,
        direction: null,
        occurredAt: null,
        counterparty: null,
      })
  );
  test.effect(
    "model output the canonical extraction schema refuses leaves the email for review without a Transaction",
    () =>
      reviewedModelOutput({
        confidence: "confident",
        amount: "-45900",
        currency: "COP",
        direction: "outflow",
        occurredAt: "2026-01-15T10:15:00-05:00",
        counterparty: null,
      })
  );
  test.effect(
    "a deterministic format captures its email without the extraction model and the model categorizes it from the redacted description",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled, modelRequests, categoryRequests } = yield* modelJourney(
          {
            confidence: "confident",
            amount: "99999",
            currency: "COP",
            direction: "outflow",
            occurredAt: "2026-01-15T10:15:00-05:00",
            counterparty: "OTRO",
          },
          [{ confidence: "confident", category: "Restaurantes" }]
        );

        expect(yield* settled(manualForward({ to: recipient, ...davibankPurchase }))).toEqual([
          { outcome: "accepted", sampled: 1, retained: 1 },
        ]);
        expect(yield* owner.exec("SELECT amount,category_id FROM transactions")).toEqual([
          { amount: "12500", category_id: categoryIds.restaurantes },
        ]);
        expect(
          yield* owner.exec("SELECT interpretation_revision FROM source_attestations")
        ).toEqual([{ interpretation_revision: "davibank-card-v2" }]);
        expect(yield* modelRequests).toEqual([]);

        const requests = yield* categoryRequests;
        expect(requests).toHaveLength(1);
        expect(requests[0]).toContain("COMERCIO FICTICIO");
      })
  );

  test.effect(
    "a future-dated deterministic extraction becomes a NeedsReviewItem instead of a retried receipt",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled } = yield* modelJourney(
          {
            confidence: "uncertain",
            amount: null,
            currency: null,
            direction: null,
            occurredAt: null,
            counterparty: null,
          },
          [{ confidence: "confident", category: "Restaurantes" }]
        );

        const future = davibankPurchase.html.replace("2026/01/15", "2099/01/15");

        expect(
          yield* settled(
            manualForward({
              to: recipient,
              quotedSender: davibankPurchase.quotedSender,
              html: future,
            })
          )
        ).toEqual([{ outcome: "needs-review", sampled: 1, retained: 1 }]);
        expect(yield* owner.exec("SELECT reason FROM ingestion_review_items")).toEqual([
          { reason: "canonical-validation-failed" },
        ]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "a future-dated model extraction becomes a NeedsReviewItem instead of a retried receipt",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled } = yield* modelJourney(
          {
            confidence: "confident",
            amount: "45900",
            currency: "COP",
            direction: "outflow",
            occurredAt: "2099-01-15T10:15:00-05:00",
            counterparty: "TIENDA FICTICIA",
          },
          [{ confidence: "confident", category: "Compras" }]
        );

        expect(yield* settled(manualForward({ to: recipient, ...unformattedPurchase }))).toEqual([
          { outcome: "needs-review", sampled: 1, retained: 1 },
        ]);
        expect(yield* owner.exec("SELECT reason FROM ingestion_review_items")).toEqual([
          { reason: "canonical-validation-failed" },
        ]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "a full BBVA card purchase email with styles, tracking links, hidden content and a phone footer becomes a Transaction through its format",
    () =>
      Effect.gen(function* () {
        const { owner, recipient, settled, modelRequests } = yield* modelJourney(
          {
            confidence: "uncertain",
            amount: null,
            currency: null,
            direction: null,
            occurredAt: null,
            counterparty: null,
          },
          [{ confidence: "confident", category: "Restaurantes" }]
        );

        expect(yield* settled(manualForward({ to: recipient, ...bbvaCardPurchase }))).toEqual([
          { outcome: "accepted", sampled: 1, retained: 1 },
        ]);
        expect(
          yield* owner.exec("SELECT amount,currency,occurred_at_ms FROM transactions")
        ).toEqual([
          { amount: "36900", currency: "COP", occurred_at_ms: Date.parse("2026-01-19T23:45:00Z") },
        ]);
        expect(
          yield* owner.exec("SELECT interpretation_revision FROM source_attestations")
        ).toEqual([{ interpretation_revision: "bbva-card-purchase-v2" }]);
        expect(yield* modelRequests).toEqual([]);
      })
  );
});
