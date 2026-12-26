import {
  AuthenticationProviderSchema,
  type BackupRecoveryCode,
  StartedBrowserLoginPairing,
  type appProviderPaths,
} from "@fidy/server/client";
import { Context, Effect, Layer, type Redacted, Schema } from "effect";

export const Provider = AuthenticationProviderSchema;

export type Provider = typeof Provider.Type;

export const LoginMethod = Schema.Union([Provider, Schema.Literal("whatsapp")]);

export type LoginMethod = typeof LoginMethod.Type;

export type SheetProvider = keyof typeof appProviderPaths;

export const Intent = Schema.Literals(["login", "signup"]);

export type Intent = typeof Intent.Type;

export const ConsentDisclosure = Schema.Struct({
  revision: Schema.String,
  text: Schema.String,
  policyUrl: Schema.String,
});

export type ConsentDisclosure = typeof ConsentDisclosure.Type;

export const DisclosureLoading = Schema.TaggedStruct("Loading", {});

export const DisclosureReady = Schema.TaggedStruct("Ready", {
  disclosure: ConsentDisclosure,
  accepted: Schema.Boolean,
});

export const DisclosureFailed = Schema.TaggedStruct("Failed", {});

export const DisclosureState = Schema.Union([DisclosureLoading, DisclosureReady, DisclosureFailed]);

export type DisclosureState = typeof DisclosureState.Type;

export const Cancelled = Schema.TaggedStruct("Cancelled", {});

export const Uncertain = Schema.TaggedStruct("Uncertain", { provider: Provider });

export const Refused = Schema.TaggedStruct("Refused", {});

export const Unavailable = Schema.TaggedStruct("Unavailable", {});

export const CodeExpired = Schema.TaggedStruct("CodeExpired", {});

export const CodeRefused = Schema.TaggedStruct("CodeRefused", {});

export const SessionEnded = Schema.TaggedStruct("SessionEnded", {});

export const AuthenticationNotice = Schema.Union([
  Cancelled,
  Uncertain,
  Refused,
  Unavailable,
  CodeExpired,
  CodeRefused,
  SessionEnded,
]);

export type AuthenticationNotice = typeof AuthenticationNotice.Type;

export const ChoosingLogin = Schema.TaggedStruct("Choosing", {
  intent: Schema.Literal("login"),
  notice: Schema.optionalKey(AuthenticationNotice),
});

export const ChoosingSignup = Schema.TaggedStruct("Choosing", {
  intent: Schema.Literal("signup"),
  disclosure: DisclosureState,
  notice: Schema.optionalKey(AuthenticationNotice),
});

export type ChoosingSignup = typeof ChoosingSignup.Type;

export const Choosing = Schema.Union([ChoosingLogin, ChoosingSignup]);

export type Choosing = typeof Choosing.Type;

export const Waiting = Schema.TaggedStruct("Waiting", { provider: Provider, intent: Intent });

export const StartingWhatsApp = Schema.TaggedStruct("StartingWhatsApp", {});

export const WaitingForWhatsApp = Schema.TaggedStruct("WaitingForWhatsApp", {
  publicCode: StartedBrowserLoginPairing.fields.publicCode,
  confirmationNumber: StartedBrowserLoginPairing.fields.confirmationNumber,
  expiresAt: StartedBrowserLoginPairing.fields.expiresAt,
});

export type WaitingForWhatsApp = typeof WaitingForWhatsApp.Type;

export const CopyStatus = Schema.Literals(["Idle", "Copied", "Failed"]);

export type CopyStatus = typeof CopyStatus.Type;

export const RecoveryCode = Schema.TaggedStruct("RecoveryCode", { copy: CopyStatus });

export const recoveryCodeShown = RecoveryCode.make({ copy: "Idle" });

export type AttemptIntent =
  | Readonly<{ intent: "login" }>
  | Readonly<{ intent: "signup"; consentRevision: string }>;

export const AuthenticationState = Schema.Union([
  Choosing,
  Waiting,
  StartingWhatsApp,
  WaitingForWhatsApp,
  RecoveryCode,
]);

export type AuthenticationState = typeof AuthenticationState.Type;

export const loginChoice: Choosing = ChoosingLogin.make({ intent: "login" });

export const choosingLogin: AuthenticationState = loginChoice;

export const webRecoveryUrl = "https://app.fidyapp.com/login";

export const SheetReturned = Schema.TaggedStruct("Returned", { url: Schema.String });

export const SheetDismissed = Schema.TaggedStruct("Dismissed", {});

export const SheetOutcome = Schema.Union([SheetReturned, SheetDismissed]);

export type SheetOutcome = typeof SheetOutcome.Type;

export class NativeActionFailed extends Schema.TaggedError<
  NativeActionFailed,
  { readonly brand: unique symbol }
>()("NativeActionFailed", {}) {}

export class ProviderSheet extends Context.Service<
  ProviderSheet,
  { readonly open: (url: string) => Effect.Effect<SheetOutcome, NativeActionFailed> }
>()("@fidy/mobile/features/authentication/contract/ProviderSheet") {}

export const AppleSigned = Schema.TaggedStruct("Signed", {
  identityToken: Schema.Redacted(Schema.String),
});

export const AppleOutcome = Schema.Union([AppleSigned, SheetDismissed]);

export type AppleOutcome = typeof AppleOutcome.Type;

export class AppleSignIn extends Context.Service<
  AppleSignIn,
  { readonly signIn: (nonce: string) => Effect.Effect<AppleOutcome, NativeActionFailed> }
>()("@fidy/mobile/features/authentication/contract/AppleSignIn") {}

export type ProviderSurfaces = Readonly<{
  sheet: ProviderSheet["Service"];
  apple: AppleSignIn["Service"];
}>;

export class ExternalPage extends Context.Service<
  ExternalPage,
  { readonly open: (url: string) => Effect.Effect<void, NativeActionFailed> }
>()("@fidy/mobile/features/authentication/contract/ExternalPage") {}

export class RecoveryClipboard extends Context.Service<
  RecoveryClipboard,
  {
    readonly copy: (
      code: Redacted.Redacted<BackupRecoveryCode>
    ) => Effect.Effect<void, NativeActionFailed>;
  }
>()("@fidy/mobile/features/authentication/contract/RecoveryClipboard") {
  static readonly memory: Layer.Layer<RecoveryClipboard> = Layer.succeed(
    this,
    this.of({ copy: () => Effect.void })
  );
}

export const ChooseIntent = Schema.TaggedStruct("intent", { intent: Intent });

export const AcceptConsent = Schema.TaggedStruct("consent", { accepted: Schema.Boolean });

export const Cancel = Schema.TaggedStruct("cancel", {});

export const RetryDisclosure = Schema.TaggedStruct("retry-disclosure", {});

export const OpenPrivacyPolicy = Schema.TaggedStruct("privacy-policy", {});

export const OpenRecovery = Schema.TaggedStruct("recover", {});

export const CopyRecoveryCode = Schema.TaggedStruct("copy-recovery-code", {});

export const ReopenWhatsApp = Schema.TaggedStruct("reopen-whatsapp", {});

export const AuthenticationCommand = Schema.Union([
  ChooseIntent,
  AcceptConsent,
  Cancel,
  RetryDisclosure,
  OpenPrivacyPolicy,
  OpenRecovery,
  CopyRecoveryCode,
  ReopenWhatsApp,
]);
