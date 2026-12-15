import { useAtomValue } from "@effect/atom-react";
import { Effect, Option, Redacted } from "effect";
import { setStringAsync } from "expo-clipboard";
import { openBrowserAsync } from "expo-web-browser";
import type { JSX } from "react";
import { run } from "../../native/app-runtime";
import { type Intent, type Provider, ProviderSheet, webRecoveryUrl } from "./contract";
import { AuthenticationModel, authenticationViewAtom, recoveryCodeAtom } from "./model";
import { type AuthenticationActions, AuthenticationScreen } from "./screen";

const withModel = <A,>(
  use: (model: AuthenticationModel["Service"]) => Effect.Effect<A>
): Effect.Effect<A, never, AuthenticationModel> =>
  Effect.flatMap(Effect.service(AuthenticationModel), use);

const external = <A,>(step: () => Promise<A>, failure: string): void =>
  run(
    Effect.tryPromise(step).pipe(
      Effect.catch((cause) => Effect.logWarning(failure, { cause: String(cause) })),
      Effect.asVoid
    )
  );

const continueWith = (provider: Provider): void =>
  run(
    Effect.flatMap(Effect.service(ProviderSheet), (sheet) =>
      withModel((model) => model.continueWith(provider, sheet))
    )
  );

const actionsFor = (code: Option.Option<string>): AuthenticationActions => ({
  onIntent: (intent: Intent) => run(withModel((model) => model.chooseIntent(intent))),
  onConsent: (accepted) => run(withModel((model) => model.acceptConsent(accepted))),
  onContinue: continueWith,
  onCancel: () => run(withModel((model) => model.cancel)),
  onRetryDisclosure: () => run(withModel((model) => model.loadDisclosure)),
  onOpenPolicy: (url) => external(() => openBrowserAsync(url), "The privacy policy did not open"),
  onOpenRecovery: () =>
    external(() => openBrowserAsync(webRecoveryUrl), "Web recovery did not open"),
  onCopyRecoveryCode: () =>
    Option.map(code, (value) =>
      external(() => setStringAsync(value), "The recovery code was not copied")
    ),
  onRecoveryCodeSaved: () => run(withModel((model) => model.acknowledgeRecoveryCode)),
});

export const AuthenticationFeature = (): JSX.Element => {
  const state = useAtomValue(authenticationViewAtom);
  const code = Option.map(useAtomValue(recoveryCodeAtom), Redacted.value);

  return <AuthenticationScreen state={state} recoveryCode={code} actions={actionsFor(code)} />;
};
