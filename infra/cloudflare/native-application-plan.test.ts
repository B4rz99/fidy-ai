import { approvedOpenAiModel } from "@fidy/server/hosted-inference-contract";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AuthProviders } from "alchemy/Auth";
import { evalStack } from "alchemy/EvalStack";
import { evaluate, isPropExpr, isResourceExpr } from "alchemy/Output";
import { FetchHttpClient } from "effect/http";
import { ConfigProvider, Effect, Schema } from "effect";
import { nativeApplication } from "./native-application";

const pinId = "76a38a57-13ac-41e9-9004-0e1e1bf41d98";

const pinFetch: typeof fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(new Request(input).url);
    expect(url.pathname).toBe(
      "/client/v4/accounts/" + "0".repeat(32) + "/access/identity_providers"
    );
    expect(init?.method).toBe("GET");

    return Promise.resolve(
      Response.json({
        success: true,
        errors: [],
        messages: [],
        result: [{ name: "Shared account PIN", type: "onetimepin", config: {}, id: pinId }],
      })
    );
  },
  { preconnect: fetch.preconnect }
);

const configuration = ConfigProvider.fromUnknown({
  RELEASE_GIT_SHA: "1".repeat(40),
  CONTRACT_DIGEST: "2".repeat(64),
  HOSTED_AI_MODEL: approvedOpenAiModel,
  CLOUDFLARE_ACCESS_ISSUER: "https://fixture.cloudflareaccess.com",
  RECOVERY_OPERATOR_EMAIL: "operator@example.com",
  BETA_PRO_OPERATOR_EMAIL: "obarboza@fidyapp.com",
  SAMPLE_REVIEWER_EMAIL: "obarboza@fidyapp.com",
  PAT_ADMISSION_KEY: "fixture-admission-key",
  OPENAI_API_KEY: "fixture",
  KAPSO_API_KEY: "fixture",
  KAPSO_WEBHOOK_SECRET: "fixture",
  RESEND_API_KEY: "fixture",
  GOOGLE_CLIENT_ID: "fixture-google",
  GOOGLE_CLIENT_SECRET: "fixture",
  MICROSOFT_CLIENT_ID: "fixture-microsoft",
  MICROSOFT_CLIENT_SECRET: "fixture",
  WOMPI_ENVIRONMENT: "sandbox",
  WOMPI_PUBLIC_KEY: "pub_test_fixture",
  WOMPI_PRIVATE_KEY: "prv_test_fixture",
  WOMPI_INTEGRITY_SECRET: "test_integrity_fixture",
  WOMPI_EVENT_SECRET: "test_events_fixture",
  WHATSAPP_BUSINESS_PORTFOLIO_ID: "123456789012345",
  NOTICE_TEMPLATES_JSON: JSON.stringify({
    ProviderLinkReminder: {
      name: "fidy_provider_link_reminder",
      language: "es",
      approval: "approved",
      body: "Tu periodo de prueba de Fidy está por terminar. Entra a app.fidyapp.com y vincula Google o Microsoft para recuperar tu cuenta de Fidy si cambias o pierdes tu WhatsApp.",
    },
    GmailForwardingVerified: {
      name: "fidy_gmail_forwarding_verified",
      language: "es",
      approval: "approved",
      body: "Confirmé la verificación de Gmail. Ahora crea el filtro de tus bancos con el paso 2 de la guía: https://docs.fidyapp.com/correo/gmail",
    },
    OAuthConnectionExpiring: {
      name: "fidy_oauth_connection_expiring",
      language: "es",
      approval: "approved",
      body: "La conexión de tu agente con Fidy está por vencer. Para reconectarlo, inicia una nueva conexión desde tu agente con https://api.fidyapp.com/mcp.",
    },
    TrialPeriodEnding: {
      name: "fidy_trial_period_ending",
      language: "es",
      approval: "approved",
      body: "Tu periodo de prueba de Fidy termina mañana. Para conservar Pro, suscríbete en https://app.fidyapp.com/upgrade.",
    },
    CaptureNeedsReview: {
      name: "fidy_capture_needs_review",
      language: "es",
      approval: "approved",
      body: "Recibí un correo de tu banco por reenvío automático, pero no pude registrarlo con certeza, así que lo dejé en Por revisar. Escríbeme «¿Qué tengo por revisar?» y lo completamos aquí.",
    },
  }),
});

const Environment = Schema.Struct({
  env: Schema.Struct({
    BROWSER_ORIGIN: Schema.String,
    GOOGLE_CLIENT_ID: Schema.String,
    GOOGLE_REDIRECT_URI: Schema.String,
  }),
});

const destinationUri = ({ uri }: { readonly uri: string }): string => uri;

const destinationHost = ({ uri }: { readonly uri: string }): string =>
  new URL("https://" + uri).host;

const Domain = Schema.Struct({ domain: Schema.optional(Schema.Unknown) });

const attribute = (value: unknown): string =>
  isPropExpr(value) && isResourceExpr(value.expr)
    ? value.expr.src.LogicalId + "." + String(value.identifier)
    : "unresolved";

const RuleAction = Schema.Struct({ type: Schema.String, value: Schema.Array(Schema.Unknown) });

type PlannedAction = Readonly<{ type: string; value: ReadonlyArray<string> }>;

const workerAction = ({ type, value }: typeof RuleAction.Type): PlannedAction => ({
  type,
  value: value.map(attribute),
});

it.effect("plans the production application on its canonical hosts with live providers", () => {
  const stack = Alchemy.Stack(
    "NativePlanFixture",
    { providers: Cloudflare.providers(), state: Alchemy.inMemoryState() },
    nativeApplication.pipe(Effect.provideService(ConfigProvider.ConfigProvider, configuration))
  );

  return evalStack(
    stack,
    (compiled) =>
      Effect.gen(function* () {
        const resources = Object.values(compiled.resources);

        const applications = resources.filter(
          (node) => node.Type === "Cloudflare.Access.Application"
        );

        expect(applications).toHaveLength(4);

        yield* Effect.forEach(
          applications,
          Effect.fnUntraced(function* (application) {
            const { allowedIdps, destinations, domain } = yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                allowedIdps: Schema.Unknown,
                domain: Schema.String,
                destinations: Schema.Array(Schema.Struct({ uri: Schema.String })),
              })
            )(application.Props);

            expect(
              yield* evaluate(allowedIdps, {}).pipe(
                Effect.provideService(FetchHttpClient.Fetch, pinFetch)
              )
            ).toEqual([pinId]);
            expect(destinations.map(destinationHost)).toEqual(["api.fidyapp.com"]);
            expect(destinations.map(destinationUri)).toEqual([domain]);
          }),
          { discard: true }
        );

        const worker = (id: string): (typeof resources)[number] => {
          const resource = resources.find((node) => node.LogicalId === id);

          if (resource === undefined) throw Error("Missing declared Worker " + id);

          return resource;
        };

        const ingress = yield* Schema.decodeUnknownEffect(Domain)(worker("Ingress").Props);
        const web = yield* Schema.decodeUnknownEffect(Domain)(worker("Web").Props);

        expect(ingress.domain).toBe("api.fidyapp.com");
        expect(web.domain).toBe("app.fidyapp.com");

        const { env: core } = yield* Schema.decodeUnknownEffect(Environment)(worker("Core").Props);

        expect(core.BROWSER_ORIGIN).toBe("https://app.fidyapp.com");
        expect(core.GOOGLE_CLIENT_ID).toBe("fixture-google");
        expect(core.GOOGLE_REDIRECT_URI).toBe("https://api.fidyapp.com/providers/google/callback");
        expect(resources.some((node) => node.LogicalId.startsWith("ReleaseSmoke"))).toBe(false);
      }),
    { stage: "production" }
  ).pipe(
    Effect.provideService(AuthProviders, {}),
    Effect.provide([Alchemist.layer(), Alchemy.inMemoryState()])
  );
});

it.effect("routes every fidymail.com address to the Email Worker on its own zone", () => {
  const stack = Alchemy.Stack(
    "NativeForwardingPlanFixture",
    { providers: Cloudflare.providers(), state: Alchemy.inMemoryState() },
    nativeApplication.pipe(Effect.provideService(ConfigProvider.ConfigProvider, configuration))
  );

  return evalStack(
    stack,
    (compiled) =>
      Effect.gen(function* () {
        const resources = Object.values(compiled.resources);

        const ofType = (type: string): typeof resources =>
          resources.filter((node) => node.Type === type);

        const zones = yield* Effect.forEach(ofType("Cloudflare.Zone.Zone"), (zone) =>
          Schema.decodeUnknownEffect(Schema.Struct({ name: Schema.String }))(zone.Props)
        );

        expect(zones).toEqual([{ name: "fidymail.com" }]);
        expect(ofType("Cloudflare.Email.Rule")).toEqual([]);

        const routings = yield* Effect.forEach(ofType("Cloudflare.Email.Routing"), (routing) =>
          Schema.decodeUnknownEffect(Schema.Struct({ zone: Schema.Unknown }))(routing.Props)
        );

        expect(routings.map(({ zone }) => attribute(zone))).toEqual(["ForwardingZone.zoneId"]);

        const catchAlls = yield* Effect.forEach(ofType("Cloudflare.Email.CatchAll"), (rule) =>
          Schema.decodeUnknownEffect(
            Schema.Struct({
              zone: Schema.Unknown,
              actions: Schema.Array(RuleAction),
            })
          )(rule.Props)
        );

        expect(
          catchAlls.map(({ zone, actions }) => ({
            zone: attribute(zone),
            actions: actions.map(workerAction),
          }))
        ).toEqual([
          {
            zone: "ForwardingRouting.zoneId",
            actions: [{ type: "worker", value: ["ForwardedEmail.workerName"] }],
          },
        ]);
      }),
    { stage: "production" }
  ).pipe(
    Effect.provideService(AuthProviders, {}),
    Effect.provide([Alchemist.layer(), Alchemy.inMemoryState()])
  );
});
