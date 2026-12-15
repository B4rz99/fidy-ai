import { browserSessionBindingPath } from "~/shell/browser-transport/contract";
import { WhatsAppStanding } from "~/shell/onboarding/contract";
import { UtcTimestamp } from "~/core/_shared/time";
import { TransactionListResponse } from "~/transactions/declarations";
import { CurrentUserMetadata } from "~/identity/declarations";
import {
  GrantedProcessingConsent,
  MissingProcessingConsent,
  RevokedProcessingConsent,
} from "~/processing-consent/declarations";
import { ResourceLimited, Unavailable } from "~/shell/public-http/contract";
import { Schema } from "effect";
import { WebSessionId } from "./model.pure";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

export type FreshSessionSubject = Readonly<{ id: string; user_id: string }>;

export type WebSessionSubject = Readonly<{ id: string; userId: string; digest: Uint8Array }>;

export type WebSessionAuthority = Readonly<{
  table: "web_sessions";
  predicate: string;
  bindings: ReadonlyArray<string | number | Uint8Array>;
}>;

export const logoutWebSessionEndpoint = HttpApiEndpoint.post("logout", "/web/session/logout", {
  success: HttpApiSchema.NoContent,
}).annotate(OpenApi.Description, "Revoke the current browser WebSession and expire its cookie.");

export const logoutEverywherePath = "/web/session/logout-everywhere";

export const logoutEverywhereEndpoint = HttpApiEndpoint.post(
  "logoutEverywhere",
  logoutEverywherePath,
  { success: HttpApiSchema.NoContent }
).annotate(
  OpenApi.Description,
  "Revoke every WebSession of the signed-in User, browser and app alike, and expire this cookie."
);

export const InitialTransactionPage = Schema.Struct({
  from: UtcTimestamp,
  to: UtcTimestamp,
  page: TransactionListResponse,
});

export type InitialTransactionPage = typeof InitialTransactionPage.Type;

export const BrowserSessionInitialContext = Schema.Union([
  Schema.Struct({
    ...GrantedProcessingConsent.fields,
    profile: CurrentUserMetadata,
    providerCredential: Schema.Literals(["established", "missing"]),
    whatsapp: WhatsAppStanding,
    transactions: Schema.OptionFromOptionalKey(InitialTransactionPage),
  }),
  MissingProcessingConsent,
  RevokedProcessingConsent,
]);

export type BrowserSessionInitialContext = typeof BrowserSessionInitialContext.Type;

export const BrowserSessionBinding = Schema.Struct({
  binding: Schema.NullOr(WebSessionId),
  initial: Schema.OptionFromOptionalKey(BrowserSessionInitialContext),
});

export const BrowserSessionGroup = HttpApiGroup.make("browserSession").add(
  HttpApiEndpoint.get("binding", browserSessionBindingPath, {
    query: Schema.Struct({
      context: Schema.optionalKey(Schema.Literals(["application", "transactions"])),
    }),
    success: BrowserSessionBinding,
    error: [ResourceLimited, Unavailable],
  }).annotate(
    OpenApi.Description,
    "Read current browser session identity before mounting authenticated state. Optional application context adds fresh Consent and same-session authorized User display metadata under the unchanged request-pressure guard; it never authorizes later work."
  )
);
