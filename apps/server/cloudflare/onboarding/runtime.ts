import { Effect, Option, Redacted, Result } from "effect";
import { HttpClient } from "effect/http";
import { whatsAppDirectSender } from "../../src/shell/channels/whatsapp/runtime";
import type {
  WhatsAppAuthenticatedInbound,
  WhatsAppIngressEnvironment,
} from "../whatsapp/contract";
import type { NativeReminderEnvironment } from "../insights/contract";
import { offerLocalProactivity } from "../insights/runtime";
import { preserveStoreAlarm } from "../runtime/sqlite/operations";
import { admitWhatsAppCaller as admitCaller } from "./internal/caller-ingress";
import {
  expireWhatsAppConnections,
  repairWhatsAppConnectionRoutes,
  repairWhatsAppConnectionSettlements,
  scheduleWhatsAppConnectionCleanup,
} from "./internal/connection";
import { advanceNextDayOffer } from "./internal/next-day";

export const admitWhatsAppCaller = Effect.fn(function* (
  environment: WhatsAppIngressEnvironment,
  inbound: WhatsAppAuthenticatedInbound
) {
  const send = whatsAppDirectSender({
    apiKey: Redacted.make(environment.KAPSO_API_KEY),
    httpClient: yield* HttpClient.HttpClient,
    sandboxPhoneNumberId: Option.fromNullishOr(environment.WHATSAPP_SANDBOX_PHONE_NUMBER_ID),
  });

  return yield* admitCaller(environment, inbound, send);
});

export const advanceOnboarding = Effect.fn(function* (
  environment: NativeReminderEnvironment,
  storage: DurableObjectStorage
) {
  yield* repairWhatsAppConnectionSettlements(environment.DIRECTORY, storage);
  yield* repairWhatsAppConnectionRoutes(environment.DIRECTORY);
  yield* expireWhatsAppConnections();
  yield* scheduleWhatsAppConnectionCleanup(storage);

  const advanced = yield* advanceNextDayOffer(
    (offer) => offerLocalProactivity(environment, offer),
    storage
  ).pipe(
    Effect.tapError((error) =>
      Effect.logWarning({
        component: "onboarding",
        operation: "nextDayOffer",
        cause: error.cause,
      })
    ),
    Effect.result
  );

  if (Result.isFailure(advanced)) {
    yield* preserveStoreAlarm(storage, advanced.failure.retryAt);
  }

  return { attempted: 1, failed: Number(Result.isFailure(advanced)) };
});
