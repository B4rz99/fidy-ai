import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import { Clock, Effect, FileSystem, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { alice } from "~/test-support/financial-user-store.test-fixture";
import { native } from "~/test-support/user-store.test-fixture";
import {
  generateDkimKey,
  signDkim,
  signDkimWithTags,
} from "~/test-support/dkim-signing.test-fixture";
import {
  forwardingJourney,
  providerRequests,
  publishKey,
  whatsAppContact,
  whatsAppMessages,
} from "~/test-support/forwarding-journey.test-fixture";

const davibankHtml = `<p>DAVIbank te notifica que realizaste con tu tarjeta Visa Oro la siguiente transacción o compra recurrente:</p>
<table><tr><td>Comercio</td><td>COMERCIO FICTICIO</td></tr><tr><td>Monto</td><td>12,500</td></tr><tr><td>Fecha</td><td>2026/01/15</td></tr><tr><td>Hora</td><td>10:15:30</td></tr></table>`;

const bankEmail = (to: string, html: string = davibankHtml): string =>
  [
    "From: DAVIbank <DAVIbankInforma@davibank.com>",
    "To: " + to,
    "Subject: Compra",
    "Date: Thu, 15 Jan 2026 10:15:30 -0500",
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    html,
    "",
  ]
    .join("\n")
    .replaceAll(/\r?\n/gu, "\r\n");

const relatedBankEmail = (to: string): string =>
  [
    "From: DAVIbank <DAVIbankInforma@davibank.com>",
    "To: " + to,
    "Subject: Compra",
    "Date: Thu, 15 Jan 2026 10:15:30 -0500",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    'Content-Type: multipart/related; boundary="related"',
    "",
    "--related",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    '<img src=3D"cid:logo"><p>DAVIbank te notifica que realizaste con tu tarjeta Visa Oro l=',
    "a siguiente transacci=C3=B3n o compra recurrente:</p>",
    "<table><tr><td>Comercio</td><td>COMERCIO FICTICIO</td></tr><tr><td>Monto</td><td>12,500</td></tr><tr><td>Fecha</td><td>2026/01/15</td></tr><tr><td>Hora</td><td>10:15:30</td></tr></table>",
    "--related",
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <logo>",
    "Content-Disposition: inline",
    "",
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "--related--",
    "--mixed",
    "Content-Type: application/pdf",
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="extracto.pdf"',
    "",
    "JVBERi0xLjcKJSVFT0YK",
    "--mixed--",
    "",
  ].join("\r\n");

const gmailConfirmation =
  "https://mail-settings.google.com/mail/vf-%5BANGjdJ_fixture%5D-confirmacion-de-prueba";

const gmailVerification = (to: string): string =>
  [
    "From: Equipo de Gmail <forwarding-noreply@google.com>",
    "To: " + to,
    "Subject: (#123456789) Confirmación de reenvío de Gmail - Recibir correo de persona@gmail.com",
    "Date: Thu, 15 Jan 2026 10:15:30 -0500",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "persona@gmail.com solicitó reenviar correo automáticamente a tu dirección.",
    "Para permitirlo, haz clic en el siguiente vínculo para confirmar la solicitud:",
    "",
    gmailConfirmation,
    "",
    "Código de confirmación: 123456789",
    "",
  ].join("\r\n");

const hourMs = 3_600_000;

const lastMessageAgo = Effect.fn(function* (
  owner: Parameters<typeof whatsAppContact>[0],
  agoMs: number
) {
  yield* owner.exec("UPDATE users SET whatsapp_verified_at_ms=whatsapp_verified_at_ms-?", agoMs);
  yield* owner.exec("UPDATE hosted_whatsapp_inbound SET occurred_ms=occurred_ms-?", agoMs);
});

const outboundAfter = Effect.fn(function* (runtime: Miniflare, count: number) {
  return yield* providerRequests(runtime).pipe(
    Effect.map((requests) => requests.filter((request) => request.kind !== "dns")),
    Effect.filterOrFail(
      (requests) => requests.length >= count,
      () => "pending" as const
    ),
    Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
  );
});

const googleSigner = Effect.fn(function* (runtime: Miniflare) {
  const key = yield* generateDkimKey();
  yield* publishKey(runtime, "20230601._domainkey.google.com", key);

  return (message: string): ReturnType<typeof signDkim> =>
    signDkim(message, {
      key,
      domain: "google.com",
      selector: "20230601",
      headers: ["from", "to", "subject", "date", "content-type"],
    });
});

const forwardingSetup = Effect.fn(function* (runtime: Miniflare) {
  const get = yield* native(() =>
    runtime.dispatchFetch("https://api.fidyapp.com/ingestion/email-forwarding", {
      headers: {
        origin: "https://app.fidyapp.com",
        cookie: "__Host-fidy_session=" + alice.bearer,
        "Fidy-Session-Binding": alice.session,
      },
    })
  );

  expect(get.status).toBe(200);

  return yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      data: Schema.Struct({
        filter: Schema.Struct({ criteria: Schema.String, revision: Schema.String }),
        steps: Schema.Array(Schema.Struct({ id: Schema.String, instruction: Schema.String })),
        setupStatus: Schema.String,
      }),
    })
  )(yield* native(() => get.json()));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "records an automatically forwarded bank email whose own DKIM signature verifies, without a WhatsApp message",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const key = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

        const signed = yield* signDkim(bankEmail(recipient), {
          key,
          domain: "davibank.com",
          selector: "bank2026",
          headers: ["from", "to", "subject", "date", "content-type"],
        });

        expect(yield* send(signed)).toBe(204);

        const captured = yield* owner.exec("SELECT amount FROM transactions").pipe(
          Effect.filterOrFail(
            (rows) => rows.length === 1,
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(captured).toEqual([{ amount: "12500" }]);
        expect(
          (yield* providerRequests(runtime)).filter((request) => request.kind === "whatsapp")
        ).toEqual([]);
      })
  );
  test.effect(
    "refuses forged, unsigned and misaligned bank emails without retaining them, trusting no upstream authentication header",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        const bank = yield* generateDkimKey();
        const attacker = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", bank);
        yield* publishKey(runtime, "mail._domainkey.attacker.example", attacker);
        const headers = ["from", "to", "subject", "date", "content-type"];

        const genuine = yield* signDkim(bankEmail(recipient), {
          key: bank,
          domain: "davibank.com",
          selector: "bank2026",
          headers,
        });

        const upstreamPass =
          "Authentication-Results: mx.google.com; dkim=pass header.i=@davibank.com; dmarc=pass\r\n";

        const forgeries = [
          genuine.replace("12,500", "912,500"),
          genuine.replace("Subject: Compra", "Subject: Compra aprobada"),
          upstreamPass + bankEmail(recipient),
          yield* signDkim(bankEmail(recipient), {
            key: attacker,
            domain: "attacker.example",
            selector: "mail",
            headers,
          }),
          yield* signDkim(bankEmail(recipient), {
            key: attacker,
            domain: "davibank.com",
            selector: "bank2026",
            headers,
          }),
          yield* signDkim(bankEmail(recipient), {
            key: bank,
            domain: "davibank.com",
            selector: "unpublished",
            headers,
          }),
        ];

        const statuses = yield* Effect.forEach(forgeries, send);
        expect(statuses).toEqual(forgeries.map(() => 422));

        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        expect((yield* native(() => bucket.list())).objects).toEqual([]);
        expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
        expect(
          (yield* providerRequests(runtime))
            .filter((request) => request.kind === "dns")
            .map((request) => request.detail)
        ).not.toContain("mail._domainkey.attacker.example TXT");
      })
  );
  test.effect(
    "confirms a Google-signed Gmail forwarding verification once and sends the approved template 30 hours after the User's last message",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        yield* lastMessageAgo(owner, 30 * hourMs);
        const signByGoogle = yield* googleSigner(runtime);
        const verification = yield* signByGoogle(gmailVerification(recipient));

        expect(yield* send(verification)).toBe(204);
        expect(yield* send(verification)).toBe(204);

        const requests = yield* outboundAfter(runtime, 2);

        expect(requests).toEqual([
          { kind: "gmail-confirmation", detail: gmailConfirmation },
          { kind: "whatsapp", detail: "template:fidy_gmail_forwarding_verified" },
        ]);

        const bucket = yield* native(() => runtime.getR2Bucket("EMAIL_BUCKET", "core"));
        expect((yield* native(() => bucket.list())).objects).toEqual([]);
        expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
      })
  );
  test.effect(
    "refuses a Gmail forwarding verification without asking Google when the shared confirmation window is spent",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const signByGoogle = yield* googleSigner(runtime);
        const verification = yield* signByGoogle(gmailVerification(recipient));

        const directory = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        const now = yield* Clock.currentTimeMillis;

        yield* native(() =>
          directory.exec(
            "INSERT INTO provider_spend_attempts(phase,at_ms,units) SELECT 'gmailConfirmation',?,100000",
            now
          )
        );

        expect(yield* send(verification)).toBe(422);
        expect(
          (yield* providerRequests(runtime)).filter(
            (request) => request.kind === "gmail-confirmation"
          )
        ).toEqual([]);
        expect(yield* whatsAppMessages(runtime)).toEqual([]);
      })
  );

  test.effect(
    "advances the setup status from not started to verification confirmed to first automatic capture, with the guide filter matching the setup query",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);

        const initial = yield* forwardingSetup(runtime);
        expect(initial.data.setupStatus).toBe("not-started");
        expect(initial.data.filter.criteria).toBe(
          "from:(BBVA@bbvanet.com.co OR DAVIbankInforma@davibank.com OR noreply@rappicard.co)"
        );
        expect(initial.data.filter.revision).toMatch(/^senders-[0-9a-f]{8}$/u);
        expect(initial.data.steps.map((step) => step.id)).toEqual([
          "add-forwarding-address",
          "await-verification",
          "create-filter",
        ]);
        expect(initial.data.steps[2]?.instruction).toContain("Reenviarlo a");

        const fs = yield* FileSystem.FileSystem;

        const guide = yield* fs.readFileString(
          new URL("../../../docs/src/content/docs/correo/gmail.md", import.meta.url).pathname
        );

        expect(guide).toContain(initial.data.filter.criteria);

        const signByGoogle = yield* googleSigner(runtime);
        const verification = yield* signByGoogle(gmailVerification(recipient));
        expect(yield* send(verification)).toBe(204);

        const confirmed = yield* forwardingSetup(runtime);
        expect(confirmed.data.setupStatus).toBe("verification-confirmed");

        const key = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

        const signed = yield* signDkim(bankEmail(recipient), {
          key,
          domain: "davibank.com",
          selector: "bank2026",
          headers: ["from", "to", "subject", "date", "content-type"],
        });

        expect(yield* send(signed)).toBe(204);

        const captured = yield* forwardingSetup(runtime).pipe(
          Effect.filterOrFail(
            (reading) => reading.data.setupStatus === "first-automatic-capture",
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(captured.data.filter).toEqual(initial.data.filter);
      })
  );
  test.effect(
    "refuses unsigned, forged, off-Google and display-name-spoofed Gmail forwarding verifications without confirming or messaging",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const signByGoogle = yield* googleSigner(runtime);
        const genuine = yield* signByGoogle(gmailVerification(recipient));

        const offGoogle = yield* signByGoogle(
          gmailVerification(recipient).replace(
            "https://mail-settings.google.com/",
            "https://mail-settings.google.com.attacker.example/"
          )
        );

        const quotedSender = yield* signByGoogle(
          gmailVerification(recipient).replace(
            "From: Equipo de Gmail <forwarding-noreply@google.com>",
            'From: "<forwarding-noreply@google.com> (via Google Docs)" <drive-shares-dm-noreply@google.com>'
          )
        );

        const forgeries = [
          gmailVerification(recipient),
          genuine.replace("vf-%5BANGjdJ_fixture", "vf-%5BANGjdJ_attacker"),
          offGoogle,
          quotedSender,
        ];

        const statuses = yield* Effect.forEach(forgeries, send);
        expect(statuses).toEqual(forgeries.map(() => 422));
        expect(
          (yield* providerRequests(runtime)).filter((request) => request.kind !== "dns")
        ).toEqual([]);
      })
  );
  test.effect(
    "refuses a bank signature with a body-length, expired expiry, misaligned identity, missing From, duplicate or non-DNS tag",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const key = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);
        const headers = ["from", "to", "subject", "date", "content-type"] as const;

        const variants: ReadonlyArray<{
          headers: ReadonlyArray<string>;
          extraTags: ReadonlyArray<readonly [string, string]>;
        }> = [
          { headers, extraTags: [["l", "1"]] },
          { headers, extraTags: [["x", "1000000000"]] },
          { headers, extraTags: [["i", "attacker@evil.example"]] },
          { headers, extraTags: [["d", "davibank.com"]] },
          { headers, extraTags: [["q", "http"]] },
          { headers: ["to", "subject", "date", "content-type"], extraTags: [] },
        ];

        const signatures = yield* Effect.forEach(variants, (variant) =>
          signDkimWithTags(bankEmail(recipient), {
            key,
            domain: "davibank.com",
            selector: "bank2026",
            headers: variant.headers,
            extraTags: variant.extraTags,
          })
        );

        expect(yield* Effect.forEach(signatures, send)).toEqual(variants.map(() => 422));
        expect(yield* owner.exec("SELECT id FROM forwarded_email_receipts")).toEqual([]);
        expect(yield* owner.exec("SELECT id FROM transactions")).toEqual([]);
      })
  );
  test.effect("accepts a bank signature with a future expiry", () =>
    Effect.gen(function* () {
      const { runtime, owner, recipient, send } = yield* forwardingJourney();
      yield* whatsAppContact(owner, runtime);
      const key = yield* generateDkimKey();
      yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

      const signed = yield* signDkimWithTags(bankEmail(recipient), {
        key,
        domain: "davibank.com",
        selector: "bank2026",
        headers: ["from", "to", "subject", "date", "content-type"],
        extraTags: [["x", "4102444800"]],
      });

      expect(yield* send(signed)).toBe(204);
      expect(yield* owner.exec("SELECT count(*) AS n FROM forwarded_email_receipts")).toEqual([
        { n: 1 },
      ]);
    })
  );
  test.effect(
    "confirms at most five distinct Gmail forwarding verifications a day and refuses the sixth without asking Google",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const signByGoogle = yield* googleSigner(runtime);

        const verifications = yield* Effect.forEach([1, 2, 3, 4, 5, 6], (attempt) =>
          signByGoogle(gmailVerification(recipient).replace("123456789", "12345678" + attempt))
        );

        const statuses = yield* Effect.forEach(verifications, send);
        expect(statuses).toEqual([204, 204, 204, 204, 204, 422]);

        const requests = yield* outboundAfter(runtime, 10);
        expect(requests.filter(({ kind }) => kind === "gmail-confirmation")).toHaveLength(5);
        expect(requests.filter(({ kind }) => kind === "whatsapp")).toEqual(
          Array.from({ length: 5 }, () => ({
            kind: "whatsapp",
            detail: "template:fidy_gmail_forwarding_verified",
          }))
        );
      })
  );
  test.effect(
    "never asks Google more than five times a day even when distinct Gmail verifications arrive at once",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const signByGoogle = yield* googleSigner(runtime);

        const verifications = yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8], (attempt) =>
          signByGoogle(gmailVerification(recipient).replace("123456789", "12345678" + attempt))
        );

        const statuses = yield* Effect.forEach(verifications, send, { concurrency: 8 });
        expect(statuses.filter((status) => status === 204)).toHaveLength(5);

        const requests = yield* outboundAfter(runtime, 10);
        expect(requests.filter(({ kind }) => kind === "gmail-confirmation")).toHaveLength(5);
      })
  );
  test.effect(
    "records a signed multipart bank email from its HTML part, ignoring inline images and attachments",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        const key = yield* generateDkimKey();
        yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

        const signed = yield* signDkim(relatedBankEmail(recipient), {
          key,
          domain: "davibank.com",
          selector: "bank2026",
          headers: ["from", "to", "subject", "date", "content-type"],
        });

        expect(yield* send(signed)).toBe(204);

        const captured = yield* owner.exec("SELECT amount FROM transactions").pipe(
          Effect.filterOrFail(
            (rows) => rows.length === 1,
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

        expect(captured).toEqual([{ amount: "12500" }]);
      })
  );
  test.effect("holds a signed bank email Fidy cannot read for review instead of refusing it", () =>
    Effect.gen(function* () {
      const { runtime, owner, recipient, send } = yield* forwardingJourney();
      const key = yield* generateDkimKey();
      yield* publishKey(runtime, "bank2026._domainkey.davibank.com", key);

      const imageOnly = bankEmail(recipient, "").replace(
        "Content-Type: text/html; charset=utf-8\r\n\r\n",
        "Content-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n"
      );

      const signed = yield* signDkim(imageOnly, {
        key,
        domain: "davibank.com",
        selector: "bank2026",
        headers: ["from", "to", "subject", "date", "content-type"],
      });

      expect(yield* send(signed)).toBe(204);

      const review = yield* owner
        .exec("SELECT source_kind,reason FROM ingestion_review_items")
        .pipe(
          Effect.filterOrFail(
            (rows) => rows.length === 1,
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") })
        );

      expect(review).toEqual([{ source_kind: "email", reason: "unsupported-content" }]);
      expect(yield* owner.exec("SELECT count(*) AS n FROM transactions")).toEqual([{ n: 0 }]);
    })
  );
  test.effect(
    "checks the Forwarding address and Consent before any DKIM lookup, Gmail confirmation or Notice",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
        yield* whatsAppContact(owner, runtime);
        const signByGoogle = yield* googleSigner(runtime);
        const verification = yield* signByGoogle(gmailVerification(recipient));

        yield* owner.exec(
          "INSERT INTO consent_history(id,user_id,record_type,grant_record_id,session_id,occurred_at_ms) VALUES('withdraw',?,'processing_withdrawal','grant',?,?)",
          alice.user,
          alice.session,
          owner.now
        );

        expect(yield* send(verification)).toBe(422);
        expect(yield* providerRequests(runtime)).toEqual([]);
        expect(yield* owner.exec("SELECT count(*) AS n FROM notices")).toEqual([{ n: 0 }]);
      })
  );
});
