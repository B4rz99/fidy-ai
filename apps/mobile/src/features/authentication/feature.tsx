import { useAtomValue } from "@effect/atom-react";
import { Effect, Option, Redacted } from "effect";
import type { JSX } from "react";
import { run } from "@/native/app-runtime";
import { AppleSignIn, type Intent, type Provider, ProviderSheet } from "./contract";
import {
  AuthenticationModel,
  authenticationViewAtom,
  codeValidityAtom,
  recoveryCodeAtom,
} from "./model";
import { type AuthenticationActions, AuthenticationScreen } from "./screen";
import { WhatsApp } from "./whatsapp";

const withModel = <A,>(
  use: (model: AuthenticationModel["Service"]) => Effect.Effect<A>
): Effect.Effect<A, never, AuthenticationModel> =>
  AuthenticationModel.pipe(Effect.service, Effect.flatMap(use));

const continueWith = (provider: Provider): void =>
  Effect.all({
    sheet: Effect.service(ProviderSheet),
    apple: Effect.service(AppleSignIn),
  }).pipe(
    Effect.flatMap((surfaces) => withModel((model) => model.continueWith(provider, surfaces))),
    run
  );

const throughWhatsApp = (
  use: (model: AuthenticationModel["Service"], whatsapp: WhatsApp["Service"]) => Effect.Effect<void>
): void =>
  WhatsApp.pipe(
    Effect.service,
    Effect.flatMap((whatsapp) => withModel((model) => use(model, whatsapp))),
    run
  );

const actions: AuthenticationActions = {
  onIntent: (intent: Intent) => run(withModel((model) => model.chooseIntent(intent))),
  onConsent: (accepted) => run(withModel((model) => model.acceptConsent(accepted))),
  onContinue: continueWith,
  onContinueWithWhatsApp: () =>
    throughWhatsApp((model, whatsapp) => model.continueWithWhatsApp(whatsapp)),
  onReopenWhatsApp: () => throughWhatsApp((model, whatsapp) => model.reopenWhatsApp(whatsapp)),
  onCancel: () => run(withModel((model) => model.cancel)),
  onRetryDisclosure: () => run(withModel((model) => model.loadDisclosure)),
  onOpenPolicy: () => run(withModel((model) => model.openPolicy)),
  onOpenRecovery: () => run(withModel((model) => model.openRecovery)),
  onCopyRecoveryCode: () => run(withModel((model) => model.copyRecoveryCode)),
  onRecoveryCodeSaved: () => run(withModel((model) => model.acknowledgeRecoveryCode)),
};

export const AuthenticationFeature = (): JSX.Element => {
  const state = useAtomValue(authenticationViewAtom);
  const code = Option.map(useAtomValue(recoveryCodeAtom), Redacted.value);
  const codeValidity = useAtomValue(codeValidityAtom);

  return (
    <AuthenticationScreen
      state={state}
      recoveryCode={code}
      codeValidity={codeValidity}
      actions={actions}
    />
  );
};
