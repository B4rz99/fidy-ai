import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { alice, seed } from "../financial-user-store.test-fixture";
import { native, nativeBillingPlatform } from "../user-store.test-fixture";
import { type DkimKey, generateDkimKey, signDkim } from "./dkim-signing.test-fixture";
import { emailProviderControl } from "./email-provider.test-fixture";

const ProviderRequests = Schema.Array(
  Schema.Struct({ kind: Schema.String, detail: Schema.String })
);

const ForwardingAddress = Schema.Struct({
  data: Schema.Struct({ address: Schema.Struct({ address: Schema.String }) }),
});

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

const providerState = Effect.fn(function* (runtime: Miniflare) {
  const namespace = yield* native(() =>
    runtime.getDurableObjectNamespace("PROVIDER_STATE", "wompi-fixture")
  );

  return namespace.getByName("provider");
});

const publishKey = Effect.fn(function* (runtime: Miniflare, name: string, key: DkimKey) {
  const provider = yield* providerState(runtime);

  const response = yield* native(() =>
    provider.fetch(emailProviderControl + "/dkim", {
      method: "PUT",
      body: JSON.stringify({ name, txt: key.record }),
    })
  );

  expect(response.status).toBe(204);
});

const providerRequests = Effect.fn(function* (runtime: Miniflare) {
  const provider = yield* providerState(runtime);
  const response = yield* native(() => provider.fetch(emailProviderControl + "/requests"));

  return yield* Schema.decodeUnknownEffect(ProviderRequests)(yield* native(() => response.json()));
});

const forwardingJourney = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBillingPlatform)();
  const owner = yield* seed(runtime, alice, false);
  yield* owner.exec(
    "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('grant',?,'processing_grant',?)",
    alice.user,
    owner.now
  );

  const disclosed = yield* native(() =>
    runtime.dispatchFetch("https://api.fidyapp.com/ingestion/email-forwarding", {
      headers: {
        origin: "https://app.fidyapp.com",
        cookie: "__Host-fidy_session=" + alice.bearer,
        "Fidy-Session-Binding": alice.session,
      },
    })
  );

  const recipient = (yield* Schema.decodeUnknownEffect(ForwardingAddress)(
    yield* native(() => disclosed.json())
  )).data.address.address;

  const { PRIVATE_EMAIL: worker } = yield* native(() =>
    runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
  );

  const send = (material: string): Effect.Effect<number> =>
    native(() =>
      worker.fetch("https://fixture.invalid/production", {
        method: "POST",
        headers: { "fidy-fixture-to": recipient },
        body: material,
      })
    ).pipe(Effect.map((response) => response.status));

  return { runtime, owner, recipient, send };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "records an automatically forwarded bank email whose own DKIM signature verifies, without a WhatsApp message",
    () =>
      Effect.gen(function* () {
        const { runtime, owner, recipient, send } = yield* forwardingJourney();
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
});
