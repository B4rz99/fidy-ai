import { expect, it } from "@effect/vitest";
import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import assert from "node:assert/strict";
import {
  makeTestOutboundTransport,
  testOutboundTransportResponse,
} from "../../../support/outbound-http";
import {
  E164PhoneNumber,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "~/core/identity/contract";
import { TranscriptText } from "~/core/agent/contract";
import { TelemetryHttpStatus } from "~/shell/observability/contract";
import {
  OutboundHttpFailure,
  type OutboundHttpRequest,
  type OutboundHttpResponse,
} from "~/shell/outbound-http/contract";
import { type OutboundHttpService } from "~/shell/outbound-http/operations";
import { UnknownJsonString } from "~/shell/schema-codecs/contract";
import {
  DisclosureDeliveryCorrelationToken,
  HostedDeliveryCorrelationToken,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppConsentAcceptance,
  type WhatsAppDelivery,
  WhatsAppSendFailed,
} from "~/shell/channels/whatsapp/contract";
import { makeHostedSender } from "~/shell/channels/whatsapp/operations";
import { makeWhatsAppDelivery, voiceUnavailableSender } from "~/shell/channels/whatsapp/runtime";

it.effect.each(["123456789", "987654321"])(
  "routes hosted replies only through the configured sandbox endpoint (%s)",
  (businessPhoneNumberId) =>
    Effect.gen(function* () {
      let addressedByPhone = false;
      const sandboxPhoneNumberId = Option.some("123456789");
      const sandboxPhone = Option.some(E164PhoneNumber.make("+573001234567"));

      const sender = makeHostedSender({
        apiKey: Redacted.make("sandbox-test-key"),
        sandboxPhoneNumberId,
        httpClient: makeTestOutboundTransport((request) => {
          if (!Predicate.isTagged(request.body, "Uint8Array")) {
            return Effect.die("Expected JSON bytes");
          }

          const body = Schema.decodeUnknownSync(
            Schema.Struct({
              to: Schema.optionalKey(Schema.String),
              recipient: Schema.optionalKey(Schema.String),
              biz_opaque_callback_data: Schema.String,
            })
          )(JSON.parse(new TextDecoder().decode(request.body.body)));

          addressedByPhone = body.to === "573001234567";
          expect(body.recipient).toBe(
            businessPhoneNumberId === "123456789" ? undefined : "CO.573001234567"
          );
          expect(body.biz_opaque_callback_data).toBe("22222222-2222-4222-8222-222222222222");

          return Effect.succeed(
            testOutboundTransportResponse(
              request,
              Response.json({
                messaging_product: "whatsapp",
                messages: [{ id: "wamid.sandbox-hosted" }],
              })
            )
          );
        }),
      });

      const result = yield* sender({
        confirmation: Option.none(),
        recipient: WhatsAppBusinessScopedUserId.make("CO.573001234567"),
        businessPhoneNumberId: WhatsAppBusinessPhoneNumberId.make(businessPhoneNumberId),
        sandboxPhone,
        text: TranscriptText.make("hola"),
        correlationToken: HostedDeliveryCorrelationToken.make(
          "22222222-2222-4222-8222-222222222222"
        ),
      });

      expect(addressedByPhone).toBe(businessPhoneNumberId === "123456789");
      expect(result.messageEvidence.providerMessageId).toBe("wamid.sandbox-hosted");
    })
);

it.effect("fails closed before provider egress when a sandbox caller has no phone evidence", () =>
  Effect.gen(function* () {
    let requests = 0;

    const sender = makeHostedSender({
      apiKey: Redacted.make("sandbox-test-key"),
      sandboxPhoneNumberId: Option.some("123456789"),
      httpClient: makeTestOutboundTransport(() => {
        requests++;

        return Effect.die("Unexpected egress");
      }),
    });

    const exit = yield* sender({
      confirmation: Option.none(),
      recipient: WhatsAppBusinessScopedUserId.make("CO.573001234567"),
      businessPhoneNumberId: WhatsAppBusinessPhoneNumberId.make("123456789"),
      sandboxPhone: Option.none(),
      text: TranscriptText.make("hola"),
      correlationToken: HostedDeliveryCorrelationToken.make("22222222-2222-4222-8222-222222222222"),
    }).pipe(Effect.exit);

    const unannotatedExit = Exit.isFailure(exit)
      ? Exit.fail(Option.getOrThrow(Cause.findErrorOption(exit.cause)))
      : exit;

    assert.deepStrictEqual(
      unannotatedExit,
      Exit.fail(
        new WhatsAppSendFailed({
          safeReason: "invalid_recipient",
          deliveryCertainty: "rejected",
          automaticRetry: false,
          responseStatus: Option.none(),
        })
      )
    );
    expect(requests).toBe(0);
  })
);

it.effect("addresses the fixed voice failure reply to the authenticated sandbox phone", () =>
  Effect.gen(function* () {
    let addressedByPhone = false;

    const sender = voiceUnavailableSender({
      apiKey: Redacted.make("sandbox-test-key"),
      sandboxPhoneNumberId: Option.some("123456789"),
      httpClient: makeTestOutboundTransport((request) => {
        if (!Predicate.isTagged(request.body, "Uint8Array")) {
          return Effect.die("Expected JSON bytes");
        }

        const body = Schema.decodeUnknownSync(
          Schema.Struct({ to: Schema.String, text: Schema.Struct({ body: Schema.String }) })
        )(JSON.parse(new TextDecoder().decode(request.body.body)));

        addressedByPhone = body.to === "573001234567";
        expect(body.text.body).toBe(
          "No pude procesar la nota de voz. Envíala de nuevo o escríbeme."
        );

        return Effect.succeed(
          testOutboundTransportResponse(
            request,
            Response.json({
              messaging_product: "whatsapp",
              messages: [{ id: "wamid.voice-refusal" }],
            })
          )
        );
      }),
    });

    yield* sender({
      caller: {
        businessScopedUserId: WhatsAppBusinessScopedUserId.make("CO.573001234567"),
        phoneNumber: Option.some(E164PhoneNumber.make("+573001234567")),
        parentBusinessScopedUserId: Option.none(),
        username: Option.none(),
        businessPortfolioId: WhatsAppBusinessPortfolioId.make("123456789"),
      },
      phoneNumberId: WhatsAppBusinessPhoneNumberId.make("123456789"),
    });
    expect(addressedByPhone).toBe(true);
  })
);

const sendInput = (
  overrides: Partial<Parameters<WhatsAppDelivery["sendText"]>[0]> = {}
): Parameters<WhatsAppDelivery["sendText"]>[0] => ({
  confirmation: Option.none(),
  businessPhoneNumberId: WhatsAppBusinessPhoneNumberId.make("123456789"),
  destination: {
    recipient: WhatsAppBusinessScopedUserId.make("CO.573001234567"),
    sandboxPhone: Option.some(E164PhoneNumber.make("+573001234567")),
  },
  text: TranscriptText.make("hola"),
  opaqueCallbackData: Option.none(),
  ...overrides,
});

const fakeOutboundHttp = (response: () => Response): OutboundHttpService => ({
  execute: () => {
    const providerResponse = response();

    return Effect.tryPromise({
      try: () => providerResponse.arrayBuffer(),
      catch: () =>
        new OutboundHttpFailure({
          reason: "response-body-failed",
          responseStatus: Option.none(),
          responseHeaders: {},
        }),
    }).pipe(
      Effect.map(
        (body) =>
          ({
            status: providerResponse.status,
            headers: {},
            body: new Uint8Array(body),
          }) satisfies OutboundHttpResponse
      )
    );
  },
});

const makeService = (
  outboundHttp: OutboundHttpService,
  deliveryMode: "bsuid" | "sandbox-phone" = "bsuid"
): WhatsAppDelivery =>
  makeWhatsAppDelivery({ deliveryMode, outboundHttp, sandboxPhoneNumberId: Option.none() });

const responseWithStatusOutsideFetchRange = (): Response => {
  const response = Response.json({}, { status: 599 });
  Object.defineProperties(response, {
    ok: { value: false },
    status: { value: 600 },
  });

  return response;
};

it.effect("encodes the BSUID message for the published Kapso destination", () =>
  Effect.gen(function* () {
    let outboundRequest: Option.Option<OutboundHttpRequest> = Option.none();

    const service = makeService({
      execute: (request) => {
        outboundRequest = Option.some(request);

        return Effect.succeed({
          status: 200,
          headers: {},
          body: new TextEncoder().encode(
            JSON.stringify({
              messaging_product: "whatsapp",
              messages: [{ id: "wamid.bsuid-outbound" }],
            })
          ),
        });
      },
    });

    const correlationToken = DisclosureDeliveryCorrelationToken.make(
      "11111111-1111-4111-8111-111111111111"
    );

    yield* service.sendText(
      sendInput({
        opaqueCallbackData: Option.some(correlationToken),
      })
    );

    const request = Option.getOrThrow(outboundRequest);

    if (!Predicate.isTagged(request, "KapsoMessages")) {
      return yield* Effect.die("unexpected destination");
    }

    expect(request.businessPhoneNumberId).toBe("123456789");
    const requestBody = yield* Schema.decodeEffect(UnknownJsonString)(request.body);
    expect(requestBody).toMatchObject({
      recipient: "CO.573001234567",
      biz_opaque_callback_data: correlationToken,
    });
    expect(requestBody).not.toHaveProperty("to");
  })
);

it.effect("forwards hosted Turn correlation without treating it as a recipient", () =>
  Effect.gen(function* () {
    let outboundRequest: Option.Option<OutboundHttpRequest> = Option.none();

    const service = makeService({
      execute: (request) => {
        outboundRequest = Option.some(request);

        return Effect.succeed({
          status: 200,
          headers: {},
          body: new TextEncoder().encode(
            JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.hosted" }] })
          ),
        });
      },
    });

    const token = HostedDeliveryCorrelationToken.make("22222222-2222-4222-8222-222222222222");
    yield* service.sendText(sendInput({ opaqueCallbackData: Option.some(token) }));
    const request = Option.getOrThrow(outboundRequest);

    if (!Predicate.isTagged(request, "KapsoMessages")) {
      return yield* Effect.die("unexpected destination");
    }

    const body = yield* Schema.decodeEffect(UnknownJsonString)(request.body);
    expect(body).toMatchObject({
      recipient: "CO.573001234567",
      biz_opaque_callback_data: token,
    });
    expect(body).not.toHaveProperty("to");
  })
);

it.effect("uses to only in explicit sandbox phone mode", () =>
  Effect.gen(function* () {
    let outboundRequest: Option.Option<OutboundHttpRequest> = Option.none();

    const service = makeService(
      {
        execute: (request) => {
          outboundRequest = Option.some(request);

          return Effect.succeed({
            status: 200,
            headers: {},
            body: new TextEncoder().encode(
              JSON.stringify({
                messaging_product: "whatsapp",
                messages: [{ id: "wamid.sandbox-outbound" }],
              })
            ),
          });
        },
      },
      "sandbox-phone"
    );

    yield* service.sendText(sendInput());

    const request = Option.getOrThrow(outboundRequest);

    if (!Predicate.isTagged(request, "KapsoMessages")) {
      return yield* Effect.die("unexpected destination");
    }

    const requestBody = yield* Schema.decodeEffect(UnknownJsonString)(request.body);
    expect(requestBody).toMatchObject({ to: "573001234567" });
    expect(requestBody).not.toHaveProperty("recipient");
  })
);

it.effect("returns validated provider evidence at the local completion time", () =>
  Effect.gen(function* () {
    const completedAt = DateTime.makeUnsafe("2026-09-01T12:34:56.000Z");
    yield* TestClock.setTime(DateTime.toEpochMillis(completedAt));

    const service = makeService(
      fakeOutboundHttp(() =>
        Response.json({
          messaging_product: "whatsapp",
          messages: [{ id: "wamid.completed" }],
        })
      )
    );

    const sent = yield* service.sendText(sendInput());

    expect(sent).toEqual({
      messageEvidence: {
        channel: "whatsapp",
        provider: "kapso",
        providerMessageId: "wamid.completed",
      },
      sentAt: completedAt,
      responseStatus: 200,
    });
  })
);

it.effect("cancels Effect HTTP execution when delivery is interrupted", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const cancelled = yield* Deferred.make<void>();

    const service = makeService({
      execute: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined))
        ),
    });

    const fiber = yield* service
      .sendText(sendInput())
      .pipe(Effect.forkChild({ startImmediately: true }));

    yield* Deferred.await(started);

    yield* Fiber.interrupt(fiber);
    yield* Deferred.await(cancelled);
    const exit = yield* Fiber.await(fiber);

    expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
  })
);

it.effect("classifies the adapter deadline as an ambiguous timeout", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();

    const service = makeService({
      execute: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    });

    const fiber = yield* service
      .sendText(sendInput())
      .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));

    yield* Deferred.await(started);
    yield* TestClock.adjust("15 seconds");
    const failure = yield* Fiber.join(fiber);

    expect(failure).toEqual(
      expect.objectContaining({
        safeReason: "timeout",
        deliveryCertainty: "ambiguous",
        automaticRetry: false,
      })
    );
  })
);

it.effect("classifies every known rejection with safe retry semantics", () =>
  Effect.gen(function* () {
    const cases = [
      {
        response: (): Response =>
          Response.json(
            { error: "BSUID recipients are not supported in sandbox mode" },
            { status: 403 }
          ),
        expected: ["sandbox_bsuid_unsupported", false] as const,
      },
      {
        response: (): Response =>
          Response.json(
            { error: "Sandbox numbers do not support BSUID recipients" },
            { status: 400 }
          ),
        expected: ["sandbox_bsuid_unsupported", false] as const,
      },
      {
        response: (): Response => Response.json({ error: { code: 131026 } }, { status: 400 }),
        expected: ["invalid_recipient", false] as const,
      },
      {
        response: (): Response => Response.json({ error: { code: 131047 } }, { status: 400 }),
        expected: ["conversation_window_closed", false] as const,
      },
      {
        response: (): Response =>
          Response.json(
            { error: "Rate limit exceeded", message: "Please try again later" },
            { status: 429 }
          ),
        expected: ["rate_limited", true] as const,
      },
      {
        response: (): Response => Response.json({ error: { code: 4 } }, { status: 400 }),
        expected: ["rate_limited", true] as const,
      },
      {
        response: (): Response => Response.json({ error: "bad api key" }, { status: 401 }),
        expected: ["authentication_failed", false] as const,
      },
      {
        response: (): Response => Response.json({ error: "forbidden" }, { status: 403 }),
        expected: ["authentication_failed", false] as const,
      },
      {
        response: (): Response => Response.json({ error: { code: 190 } }, { status: 400 }),
        expected: ["authentication_failed", false] as const,
      },
      {
        response: (): Response => Response.json({ error: { code: 131016 } }, { status: 400 }),
        expected: ["provider_unavailable", true] as const,
      },
      {
        response: (): Response =>
          Response.json({ error: "another provider rejection" }, { status: 400 }),
        expected: ["invalid_response", false] as const,
      },
      {
        response: (): Response => new Response("not-json", { status: 400 }),
        expected: ["invalid_response", false] as const,
      },
      {
        response: responseWithStatusOutsideFetchRange,
        expected: ["invalid_response", false] as const,
      },
    ];

    yield* Effect.forEach(
      cases,
      (testCase) =>
        Effect.gen(function* () {
          const service = makeService(fakeOutboundHttp(testCase.response));
          const failure = yield* service.sendText(sendInput()).pipe(Effect.flip);
          expect(failure._tag).toBe("WhatsAppSendFailed");
          expect(failure).toEqual(
            expect.objectContaining({
              safeReason: testCase.expected[0],
              deliveryCertainty: "rejected",
              automaticRetry: testCase.expected[1],
            })
          );
        }),
      { discard: true }
    );
  })
);

it.effect("maps redirect responses to closed definitive failures", () =>
  Effect.forEach(
    [302, 307, 308],
    (status) =>
      Effect.gen(function* () {
        const service = makeService({
          execute: () =>
            Effect.succeed({
              status,
              headers: {},
              body: new TextEncoder().encode("private redirect body"),
            }),
        });

        const exit = yield* service.sendText(sendInput()).pipe(Effect.exit);

        const unannotatedExit = Exit.isFailure(exit)
          ? Exit.fail(Option.getOrThrow(Cause.findErrorOption(exit.cause)))
          : exit;

        assert.deepStrictEqual(
          unannotatedExit,
          Exit.fail(
            new WhatsAppSendFailed({
              safeReason: "invalid_response",
              deliveryCertainty: "rejected",
              automaticRetry: false,
              responseStatus: Option.some(TelemetryHttpStatus.make(status)),
            })
          )
        );
        expect(String(exit)).not.toContain("private redirect body");
      }),
    { discard: true }
  )
);

it.effect("classifies timeout and transport outcomes as ambiguous and not retryable", () =>
  Effect.gen(function* () {
    const cases = [
      {
        outboundHttp: {
          execute: (): Effect.Effect<OutboundHttpResponse, OutboundHttpFailure> =>
            Effect.fail(
              new OutboundHttpFailure({
                reason: "transport-failed",
                responseStatus: Option.none(),
                responseHeaders: {},
              })
            ),
        } satisfies OutboundHttpService,
        safeReason: "provider_unavailable",
      },
      {
        outboundHttp: fakeOutboundHttp(() => new Response("request timeout", { status: 408 })),
        safeReason: "timeout",
      },
      {
        outboundHttp: fakeOutboundHttp(
          () => new Response("malformed maintenance body", { status: 503 })
        ),
        safeReason: "provider_unavailable",
      },
    ];

    yield* Effect.forEach(
      cases,
      (testCase) =>
        Effect.gen(function* () {
          const service = makeService(testCase.outboundHttp);
          const failure = yield* service.sendText(sendInput()).pipe(Effect.flip);
          expect(failure).toEqual(
            expect.objectContaining({
              safeReason: testCase.safeReason,
              deliveryCertainty: "ambiguous",
              automaticRetry: false,
            })
          );
        }),
      { discard: true }
    );
  })
);

it.effect("fails unknown, malformed, oversized, and incomplete responses closed", () =>
  Effect.gen(function* () {
    const cases = [
      {
        response: (): Response => Response.json({ error: { code: 999_999 } }, { status: 418 }),
        certainty: "rejected",
      },
      {
        response: (): Response => new Response("not-json", { status: 200 }),
        certainty: "ambiguous",
      },
      {
        response: (): Response =>
          new Response("x", {
            status: 200,
            headers: { "content-length": String(64 * 1_024 + 1) },
          }),
        certainty: "ambiguous",
      },
      {
        response: (): Response =>
          new Response("x", {
            status: 400,
            headers: { "content-length": String(64 * 1_024 + 1) },
          }),
        certainty: "rejected",
      },
      {
        response: (): Response =>
          new Response(null, {
            status: 200,
            headers: { "content-length": String(64 * 1_024 + 1) },
          }),
        certainty: "ambiguous",
      },
      {
        response: (): Response => new Response(new Uint8Array(64 * 1_024 + 1), { status: 200 }),
        certainty: "ambiguous",
      },
      {
        response: (): Response =>
          new Response(new Uint8Array(64 * 1_024 + 1), {
            status: 200,
            headers: { "content-length": "1" },
          }),
        certainty: "ambiguous",
      },
      {
        response: (): Response => new Response(new Uint8Array(64 * 1_024 + 1), { status: 400 }),
        certainty: "rejected",
      },
      {
        response: (): Response => new Response(null, { status: 204 }),
        certainty: "ambiguous",
      },
      {
        response: (): Response => Response.json({ messaging_product: "whatsapp", messages: [] }),
        certainty: "ambiguous",
      },
    ];

    yield* Effect.forEach(
      cases,
      (testCase) =>
        Effect.gen(function* () {
          const service = makeService(fakeOutboundHttp(testCase.response));
          const failure = yield* service.sendText(sendInput()).pipe(Effect.flip);
          expect(failure).toEqual(
            expect.objectContaining({
              safeReason: "invalid_response",
              deliveryCertainty: testCase.certainty,
              automaticRetry: false,
            })
          );
        }),
      { discard: true }
    );
  })
);

it.effect("keeps provider bodies and send inputs out of typed failures", () =>
  Effect.gen(function* () {
    const sensitive = {
      credential: "secret-api-key",
      text: "mi saldo privado",
      phone: "+573009998877",
      bsuid: "CO.privatebsuid",
      response: "remote-private-body",
    };

    const service = makeWhatsAppDelivery({
      deliveryMode: "bsuid",
      sandboxPhoneNumberId: Option.none(),
      outboundHttp: fakeOutboundHttp(() =>
        Response.json(
          {
            error: {
              code: 999_999,
              message: sensitive.response,
              error_data: { details: sensitive.phone },
            },
          },
          { status: 400 }
        )
      ),
    });

    const failure = yield* service
      .sendText(
        sendInput({
          destination: {
            recipient: WhatsAppBusinessScopedUserId.make(sensitive.bsuid),
            sandboxPhone: Option.some(E164PhoneNumber.make(sensitive.phone)),
          },
          text: TranscriptText.make(sensitive.text),
        })
      )
      .pipe(Effect.flip);

    const ordinaryOutput = yield* Schema.encodeEffect(UnknownJsonString)(failure);

    expect(ordinaryOutput).toBe(
      '{"safeReason":"invalid_response","deliveryCertainty":"rejected","automaticRetry":false,"responseStatus":{"_id":"Option","_tag":"Some","value":400},"_tag":"WhatsAppSendFailed"}'
    );

    for (const secret of Object.values(sensitive)) expect(ordinaryOutput).not.toContain(secret);
  })
);

it.effect("rejects sandbox delivery locally when authenticated phone evidence is absent", () =>
  Effect.gen(function* () {
    const service = makeService(
      fakeOutboundHttp(() => Response.json({})),
      "sandbox-phone"
    );

    const failure = yield* service
      .sendText(
        sendInput({
          destination: {
            recipient: WhatsAppBusinessScopedUserId.make("CO.573001234567"),
            sandboxPhone: Option.none(),
          },
        })
      )
      .pipe(Effect.flip);

    expect(failure).toEqual(
      expect.objectContaining({
        safeReason: "invalid_recipient",
        deliveryCertainty: "rejected",
        automaticRetry: false,
      })
    );
  })
);

it.effect(
  "keeps the exact confirmation command in a button while showing only readable review text",
  () =>
    Effect.gen(function* () {
      let outboundRequest: Option.Option<OutboundHttpRequest> = Option.none();

      const service = makeService({
        execute: (request) => {
          outboundRequest = Option.some(request);

          return Effect.succeed({
            status: 200,
            headers: {},
            body: new TextEncoder().encode(
              JSON.stringify({
                messaging_product: "whatsapp",
                messages: [{ id: "wamid.confirm-button" }],
              })
            ),
          });
        },
      });

      const command = `CONFIRMAR ${"a".repeat(64)}`;
      yield* service.sendText(
        sendInput({
          text: TranscriptText.make("Cambiar el presupuesto de Restaurantes a 300.000 pesos."),
          confirmation: Option.some({ command }),
        })
      );
      const request = Option.getOrThrow(outboundRequest);

      if (!Predicate.isTagged(request, "KapsoMessages")) {
        return yield* Effect.die("Unexpected destination");
      }

      const body = yield* Schema.decodeEffect(UnknownJsonString)(request.body);
      expect(body).toMatchObject({
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: "Cambiar el presupuesto de Restaurantes a 300.000 pesos." },
          action: { buttons: [{ type: "reply", reply: { id: command, title: "Confirmar" } }] },
        },
      });
      expect(body).not.toHaveProperty("text");
    })
);

it.effect("offers the Consent disclosure with one fixed Acepto reply button", () =>
  Effect.gen(function* () {
    let outboundRequest: Option.Option<OutboundHttpRequest> = Option.none();

    const service = makeService({
      execute: (request) => {
        outboundRequest = Option.some(request);

        return Effect.succeed({
          status: 200,
          headers: {},
          body: new TextEncoder().encode(
            JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.consent" }] })
          ),
        });
      },
    });

    yield* service.sendText(
      sendInput({
        text: TranscriptText.make("Toca Acepto para crear tu cuenta."),
        confirmation: Option.some(WhatsAppConsentAcceptance.make({})),
      })
    );
    const request = Option.getOrThrow(outboundRequest);

    if (!Predicate.isTagged(request, "KapsoMessages")) {
      return yield* Effect.die("Unexpected destination");
    }

    expect(yield* Schema.decodeEffect(UnknownJsonString)(request.body)).toMatchObject({
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "Toca Acepto para crear tu cuenta." },
        action: {
          buttons: [{ type: "reply", reply: { id: "fidy-consent-accept", title: "Acepto" } }],
        },
      },
    });
  })
);

it.effect("refuses an oversized confirmation review before provider egress", () =>
  Effect.gen(function* () {
    let requests = 0;

    const service = makeService({
      execute: () => {
        requests++;

        return Effect.die("must not send a truncated confirmation");
      },
    });

    const outcome = yield* service
      .sendText(
        sendInput({
          text: TranscriptText.make("a".repeat(1025)),
          confirmation: Option.some({ command: `CONFIRMAR ${"a".repeat(64)}` }),
        })
      )
      .pipe(Effect.exit);

    expect(Exit.isFailure(outcome)).toBe(true);
    expect(requests).toBe(0);
  })
);
