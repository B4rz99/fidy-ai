import { Clock, DateTime, Effect, Option, Record, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import {
  ConfirmationNumberChallenge,
  StartedBrowserLoginPairing,
} from "~/browser-login/model.pure";
import { categoryIds } from "~/categories/model.pure";
import type { Direction } from "~/transactions/model.pure";
import { AuthenticatedAppPairing, browserLoginApprovalMessage } from "~/browser-login/declarations";
import { ownerCheckUrl } from "~/maintenance/maintenance-contract";
import { productionTopology } from "~/runtime/runtime-contract";
import { storeReadinessUrl } from "~/runtime/sqlite/sqlite-contract";
import { chatWith, inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import { native } from "~/test-support/user-store.test-fixture";
import { fixtureProviderIssuers } from "~/directory/oidc-issuers.test-fixture";

const secondMs = 1000;

const trialLengthMs = 604800000;

export type FixtureUser = Readonly<{ userId: string; caller: string }>;

export type AppFixtureUser = FixtureUser & Readonly<{ subject: string }>;

export const appFixtureNames = ["alice", "bob"] as const;

export const appFixtureUsers: Readonly<Record<(typeof appFixtureNames)[number], AppFixtureUser>> = {
  alice: {
    userId: "24000000-0000-4000-8000-000000000501",
    caller: "CO.Alice",
    subject: "fixture-alice",
  },
  bob: { userId: "24000000-0000-4000-8000-000000000502", caller: "CO.Bob", subject: "fixture-bob" },
};

export const prepareFixtureUser = Effect.fn(function* (
  runtime: Miniflare,
  { userId, caller }: FixtureUser
) {
  const user = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
  const directory = yield* native(() => runtime.getDurableObjectNamespace("DIRECTORY", "core"));
  const ready = yield* native(() => directory.getByName("directory-v1").fetch(storeReadinessUrl));

  if (!ready.ok) return yield* Effect.die("Native directory is unavailable");
  yield* native(() => user.getByName(userId).fetch(ownerCheckUrl, { method: "POST" }));

  const owner = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
  );

  const routes = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const now = yield* Clock.currentTimeMillis;
  yield* native(() =>
    owner.exec(
      "INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_verified_at_ms) VALUES(?,'CO','es-CO','America/Bogota',?,?,?,'portfolio',?,?)",
      userId,
      now,
      now,
      now + trialLengthMs,
      caller,
      now - secondMs
    )
  );
  yield* native(() =>
    owner.exec(
      "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('fixture-grant',?,'processing_grant',?)",
      userId,
      now
    )
  );
  yield* native(() =>
    routes.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES('portfolio',?,?,'dev-fixture',1)",
      caller,
      userId
    )
  );
});

export const linkFixtureProviders = Effect.fn(function* (
  runtime: Miniflare,
  { userId, subject }: AppFixtureUser
) {
  const user = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));

  const owner = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
  );

  const routes = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    Object.values(fixtureProviderIssuers),
    (issuer) =>
      Effect.andThen(
        native(() =>
          owner.exec(
            "INSERT INTO provider_credentials(issuer,subject,user_id,established_at_ms) VALUES(?,?,?,?)",
            issuer,
            subject,
            userId,
            now
          )
        ),
        native(() =>
          routes.exec(
            "INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt,established) VALUES(?,?,?,'dev-fixture',1)",
            issuer,
            subject,
            userId
          )
        )
      ),
    { discard: true }
  );

  const registered = yield* native(() =>
    user.getByName(userId).fetch(ownerCheckUrl, { method: "POST" })
  );

  if (!registered.ok) return yield* Effect.die("The fixture User lifetime was not registered");
});

const StoredChallenge = Schema.Tuple([
  Schema.Struct({
    confirmation_number_challenge: Schema.fromJsonString(ConfirmationNumberChallenge),
  }),
]);

const SentButton = Schema.Struct({ id: Schema.String, title: Schema.String });

export type SentButton = typeof SentButton.Type;

const SentMessages = Schema.Struct({
  text: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
  interactive: Schema.optionalKey(
    Schema.Struct({
      body: Schema.Struct({ text: Schema.String }),
      action: Schema.Struct({ buttons: Schema.Array(Schema.Struct({ reply: SentButton })) }),
    })
  ),
}).pipe(Schema.fromJsonString, Schema.Array);

export const sentWhatsAppMessages = Effect.fn(function* (runtime: Miniflare) {
  const { FIXTURE_PROVIDER } = yield* native(() =>
    runtime.getBindings<{
      FIXTURE_PROVIDER: Readonly<{ fetch: (url: string) => Promise<Response> }>;
    }>("core")
  );

  const reply = yield* native(() => FIXTURE_PROVIDER.fetch("https://kapso.fixture.invalid/sent"));

  const messages = yield* Schema.decodeUnknownEffect(SentMessages)(
    yield* native(() => reply.json())
  );

  return messages.map(({ text, interactive }) => ({
    body: interactive?.body.text ?? text?.body,
    buttons: (interactive?.action.buttons ?? []).map(({ reply: button }) => button),
  }));
});

export const tapButton = Effect.fn(function* (
  runtime: Miniflare,
  button: SentButton,
  options: Omit<Parameters<typeof inboundWith>[1], "content">
) {
  return yield* inboundWith(runtime, {
    ...options,
    content: {
      type: "interactive",
      interactive: { type: "button_reply", button_reply: button },
    },
  });
});

export const numberAnswers = ["matching", "other"] as const;

export type NumberAnswer = (typeof numberAnswers)[number];

export const answerPairingAs = Effect.fn(function* (
  runtime: Miniflare,
  caller: string,
  { publicCode, answer }: Readonly<{ publicCode: string; answer: NumberAnswer }>
) {
  const asked = yield* chatWith(runtime, {
    text: browserLoginApprovalMessage(publicCode),
    caller,
  });

  if (!asked.ok) return asked;
  yield* native(() => asked.arrayBuffer());

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const [{ confirmation_number_challenge: challenge }] = yield* Schema.decodeUnknownEffect(
    StoredChallenge
  )(
    yield* native(() =>
      directory.exec(
        "SELECT confirmation_number_challenge FROM browser_pairings WHERE public_code=?",
        publicCode
      )
    )
  );

  const prompt = (yield* sentWhatsAppMessages(runtime)).findLast(
    ({ body, buttons }) => buttons.length > 0 && body?.includes(publicCode)
  );

  const button = prompt?.buttons.find(
    ({ title }) => (title === String(challenge.matching)) === (answer === "matching")
  );

  if (button === undefined) return yield* Effect.die("WhatsApp was not sent the login numbers");

  return yield* tapButton(runtime, button, { caller });
});

export const approvePairingAs = Effect.fn(function* (
  runtime: Miniflare,
  caller: string,
  publicCode: string
) {
  return yield* answerPairingAs(runtime, caller, { publicCode, answer: "matching" });
});

const api = `https://${productionTopology.ingress.hostname}`;

const appCall = (
  runtime: Miniflare,
  path: string,
  {
    authorization,
    body,
  }: Readonly<{
    authorization: Option.Option<string>;
    body: Option.Option<unknown>;
  }>
): Effect.Effect<Awaited<ReturnType<Miniflare["dispatchFetch"]>>> =>
  native(() => {
    const headers = new Headers({
      "content-type": "application/json",
      "CF-Connecting-IP": "192.0.2.1",
    });

    Option.map(authorization, (value) => headers.set("authorization", value));

    return runtime.dispatchFetch(api + path, {
      method: "POST",
      headers,
      body: body.pipe(
        Option.map((value) => JSON.stringify(value)),
        Option.getOrUndefined
      ),
    });
  });

export const appBearerAs = Effect.fn(function* (runtime: Miniflare, user: FixtureUser) {
  const started = yield* appCall(runtime, "/app/pairings", {
    authorization: Option.none(),
    body: Option.none(),
  });

  if (!started.ok) return yield* Effect.die("The fixture app pairing did not start");

  const pairing = yield* Schema.decodeUnknownEffect(StartedBrowserLoginPairing)(
    yield* native(() => started.json())
  );

  if (!(yield* approvePairingAs(runtime, user.caller, pairing.publicCode)).ok) {
    return yield* Effect.die("The fixture app pairing was not approved");
  }

  const redeemed = yield* appCall(runtime, "/app/pairings/redeem", {
    authorization: Option.none(),
    body: Option.some(yield* Schema.encodeEffect(StartedBrowserLoginPairing)(pairing)),
  });

  if (
    !redeemed.ok ||
    redeemed.headers.get("set-cookie") !== null ||
    redeemed.headers.get("cache-control") !== "no-store"
  ) {
    return yield* Effect.die("The fixture app pairing redemption broke the app bearer contract");
  }

  const { session } = yield* Schema.decodeUnknownEffect(AuthenticatedAppPairing)(
    yield* native(() => redeemed.json())
  );

  return Redacted.value(session);
});

export const fixtureLedgers = ["full", "worst-case", "history"] as const;

export type FixtureLedger = (typeof fixtureLedgers)[number];

type LedgerEntry = Readonly<{
  amount: string;
  category: keyof typeof categoryIds;
  direction: Direction;
  counterparty: string;
}>;

const outflow = (
  category: LedgerEntry["category"],
  amount: string,
  counterparty: string
): LedgerEntry => ({ category, amount, counterparty, direction: "outflow" });

const maximumCounterpartyLength = 120;

const worstCaseOutflow = 123_456_789_012;

const worstCaseOutflowStep = 7_654_321;

const longCounterparty = "Almacenes y Supermercados La Gran Esquina del Barrio Chapinero Alto "
  .repeat(2)
  .slice(0, maximumCounterpartyLength)
  .trim();

const historyLength = 70;

const historyBaseAmount = 1000;

const historyCategories = ["mercado", "transporte", "restaurantes", "servicios"] as const;

const ledgers: Readonly<
  Record<FixtureLedger, Readonly<{ entries: ReadonlyArray<LedgerEntry>; restaurantCap: string }>>
> = {
  full: {
    restaurantCap: "400000",
    entries: [
      { category: "ingresos", amount: "4800000", counterparty: "Acme S.A.", direction: "inflow" },
      outflow("restaurantes", "48500", "El Corral"),
      outflow("restaurantes", "92000", "Crepes & Waffles"),
      outflow("mercado", "236400", "Éxito"),
      outflow("transporte", "18000", "Cabify"),
      outflow("vivienda", "1650000", "Arriendo"),
      outflow("servicios", "128900", "Claro"),
      outflow("entretenimiento", "45900", "Cine Colombia"),
    ],
  },
  history: {
    restaurantCap: "400000",
    entries: Array.from({ length: historyLength }, (_, index) =>
      outflow(
        historyCategories[index % historyCategories.length] ?? "mercado",
        String(historyBaseAmount + index),
        `Comercio ${index + 1}`
      )
    ),
  },
  "worst-case": {
    restaurantCap: "50000",
    entries: [
      {
        category: "ingresos",
        amount: "987654321098.99",
        counterparty: longCounterparty,
        direction: "inflow",
      },
      ...Record.keys(categoryIds)
        .filter((category) => category !== "ingresos")
        .map((category, index) =>
          outflow(
            category,
            String(worstCaseOutflow - index * worstCaseOutflowStep),
            longCounterparty
          )
        ),
    ],
  },
};

export const seedFixtureLedger = Effect.fn(function* (
  runtime: Miniflare,
  user: FixtureUser,
  ledger: FixtureLedger
) {
  const authorization = Option.some("Bearer " + (yield* appBearerAs(runtime, user)));
  const now = yield* DateTime.now;
  const { entries, restaurantCap } = ledgers[ledger];

  const budget = yield* appCall(runtime, "/budgets", {
    authorization,
    body: Option.some({
      categoryId: categoryIds.restaurantes,
      cap: { amount: restaurantCap, currency: "COP" },
    }),
  });

  if (!budget.ok) return yield* Effect.die("The fixture Budget was not created");

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: user.userId })
  );

  yield* Effect.forEach(
    entries,
    Effect.fnUntraced(function* (entry, index) {
      yield* native(() => store.exec("DELETE FROM canonical_request_buckets"));

      const recorded = yield* appCall(runtime, "/transactions", {
        authorization,
        body: Option.some({
          money: { amount: entry.amount, currency: "COP" },
          categoryId: categoryIds[entry.category],
          direction: entry.direction,
          counterparty: entry.counterparty,
          occurredAt: now.pipe(DateTime.subtract({ minutes: index }), DateTime.formatIso),
        }),
      });

      if (!recorded.ok) {
        return yield* Effect.die(
          `The fixture Transaction was not recorded: ${recorded.status} ${yield* native(() => recorded.text())}`
        );
      }
    }),
    { discard: true }
  );

  yield* appCall(runtime, "/app/session/logout", { authorization, body: Option.none() });
});
