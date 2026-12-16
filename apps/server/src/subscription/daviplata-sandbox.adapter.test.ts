import assert from "node:assert/strict";
import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { expect, it } from "vitest";
import { type OutboundHttpService, makeWompiOutboundHttp } from "~/outbound-http/operations";
import {
  makeOutboundTransportFixture,
  testOutboundTransportResponse,
} from "~/test-support/outbound-http";
import { workerDigest } from "~/subscription/internal/wompi-runtime";
import {
  DaviplataSandboxProofFailure,
  authorizeDaviplataSandbox,
  requireDaviplataSandboxPolicy,
} from "./daviplata-sandbox.test-fixture";

const ProofFailureProjection = Schema.TaggedStruct("DaviplataSandboxProofFailure", {
  stage: Schema.String,
});

const endpoint = "https://api-sandbox.wompi.co/v1/webhook_events/daviplata_response/sandbox";

const policy = { sendUrl: endpoint, confirmUrl: endpoint };

const outboundFor = (
  handler: Parameters<typeof makeOutboundTransportFixture>[0]
): OutboundHttpService =>
  makeWompiOutboundHttp({
    environment: "sandbox",
    publicKey: "pub_test_synthetic_only",
    privateKey: Redacted.make("synthetic-private"),
    integritySecret: Redacted.make("synthetic-integrity"),
    digest: workerDigest,
    daviplataSandboxPolicy: Option.some(policy),
    httpClient: makeOutboundTransportFixture(handler),
  });

type ProtocolPremise = Readonly<{
  name: string;
  failureStage: DaviplataSandboxProofFailure["stage"];
  sendUrl: string;
  confirmUrl: string;
  wrongIdentityAt: number;
  malformedAt: number;
  stopAt: number;
}>;

const ordinary: ProtocolPremise = {
  name: "ordinary",
  failureStage: "destinations",
  sendUrl: endpoint + "?token=daviplata_devtest_synthetic&operation=RESEND_OTP",
  confirmUrl: endpoint + "?token=daviplata_devtest_synthetic&operation=VALIDATE_OTP_API",
  wrongIdentityAt: 0,
  malformedAt: 0,
  stopAt: 3,
};

const syntheticBody = (step: number, premise: ProtocolPremise): string => {
  if (step === premise.malformedAt) return "not-json";

  if (step === 1) {
    return JSON.stringify({
      data: {
        id: "daviplata_devtest_synthetic",
        status: "PENDING",
        url_services: {
          token: "synthetic-send-bearer",
          code_otp_send: premise.sendUrl,
          code_otp_validate: premise.confirmUrl,
        },
      },
    });
  }

  return JSON.stringify({
    data: {
      subscription: {
        PK:
          step === premise.wrongIdentityAt
            ? "synthetic-foreign-authorization"
            : "daviplata_devtest_synthetic",
        status: step === 2 ? "PENDING" : "APPROVED",
      },
      authorization: { access_token: "synthetic-confirm-bearer" },
    },
  });
};

it.each([
  {
    environment: "production",
    sendUrl: Option.some(policy.sendUrl),
    confirmUrl: Option.some(policy.confirmUrl),
  },
  {
    environment: "sandbox",
    sendUrl: Option.none<string>(),
    confirmUrl: Option.some(policy.confirmUrl),
  },
  {
    environment: "sandbox",
    sendUrl: Option.some(policy.sendUrl),
    confirmUrl: Option.none<string>(),
  },
  {
    environment: "sandbox",
    sendUrl: Option.some("https://production.wompi.co/synthetic-test/send"),
    confirmUrl: Option.some(policy.confirmUrl),
  },
  {
    environment: "sandbox",
    sendUrl: Option.some(policy.sendUrl),
    confirmUrl: Option.some("https://sandbox.wompi.co.evil.example/confirm"),
  },
])("rejects unreviewed or missing Sandbox policy before provider work ($environment)", (input) =>
  Effect.runPromise(
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* Effect.exit(requireDaviplataSandboxPolicy(input)),
        Exit.fail(new DaviplataSandboxProofFailure({ stage: "policy" }))
      );
    })
  )
);

it.each<ProtocolPremise>([
  { ...ordinary, name: "send destination", sendUrl: `${policy.sendUrl}/unreviewed`, stopAt: 1 },
  {
    ...ordinary,
    name: "confirm destination",
    confirmUrl: `${policy.confirmUrl}/unreviewed`,
    stopAt: 1,
  },
  {
    ...ordinary,
    name: "send identity",
    failureStage: "otp-send-identity",
    wrongIdentityAt: 2,
    stopAt: 2,
  },
  {
    ...ordinary,
    name: "confirm identity",
    failureStage: "otp-confirm-identity",
    wrongIdentityAt: 3,
  },
  {
    ...ordinary,
    name: "malformed response",
    failureStage: "tokenization-response",
    malformedAt: 1,
    stopAt: 1,
  },
])(
  "rejects $name substitution before releasing further authority and without replaying a POST",
  (premise) =>
    Effect.runPromise(
      Effect.gen(function* () {
        let requests = 0;

        const outbound = outboundFor((request) => {
          requests += 1;

          return request.pipe(
            testOutboundTransportResponse(new Response(syntheticBody(requests, premise))),
            Effect.succeed
          );
        });

        assert.deepStrictEqual(
          yield* Effect.exit(authorizeDaviplataSandbox({ outbound, policy, outcome: "approved" })),
          Exit.fail(new DaviplataSandboxProofFailure({ stage: premise.failureStage }))
        );
        expect(requests).toBe(premise.stopAt);
      })
    )
);

it("rotates the synthetic one-use service bearer and confirms the same reusable authorization once", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let requests = 0;
      const authorization: Array<string> = [];

      const outbound = outboundFor((request) => {
        requests += 1;
        authorization.push(new Headers(request.headers).get("authorization") ?? "");

        return request.pipe(
          testOutboundTransportResponse(new Response(syntheticBody(requests, ordinary))),
          Effect.succeed
        );
      });

      const token = yield* authorizeDaviplataSandbox({ outbound, policy, outcome: "declined" });
      expect(Redacted.value(token)).toBe("daviplata_devtest_synthetic");
      expect(requests).toBe(3);
      expect(authorization).toEqual([
        "Bearer pub_test_synthetic_only",
        "Bearer synthetic-send-bearer",
        "Bearer synthetic-confirm-bearer",
      ]);
    })
  ));

it("identifies a failed OTP-send response without retaining provider content or replaying the request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let requests = 0;

      const outbound = outboundFor((request) => {
        requests += 1;

        return request.pipe(
          testOutboundTransportResponse(
            new Response(
              requests === 2
                ? JSON.stringify({ private: "synthetic-provider-secret" })
                : syntheticBody(requests, ordinary)
            )
          ),
          Effect.succeed
        );
      });

      const failure = yield* authorizeDaviplataSandbox({
        outbound,
        policy,
        outcome: "approved",
      }).pipe(Effect.flip);

      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(failure);
      const projected = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(encoded);
      expect(projected).toEqual(ProofFailureProjection.make({ stage: "otp-send-response" }));
      expect(requests).toBe(2);
    })
  ));
