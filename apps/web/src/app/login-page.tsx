import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { type JSX, type ReactNode, useCallback, useState } from "react";
import {
  BrowserLoginPairingFeature,
  type BrowserLoginPresentation,
} from "@/features/browser-login/feature";
import {
  ProviderChoices,
  ProviderConsentCheck,
  ProviderFeedback,
  ProviderGate,
  ProviderPurpose,
  ProviderRecoveryCode,
  ProviderResult,
  type ProviderSignIn,
  useProviderSignIn,
} from "@/features/provider-sign-in/code";
import { destinationAfterLogin } from "@/session/login-destination";
import {
  AccessAction,
  AccessHeading,
  AccessLayout,
  type AccessMethod,
  AccessMethodIcon,
} from "@/ui/components/access";
import { PendingRead } from "@/ui/components/pending-read";
import { Button } from "@/ui/components/button";

const LoginMethods = ({
  choose,
}: Readonly<{ choose: (method: AccessMethod) => void }>): JSX.Element => (
  <>
    <div data-access-divider="" aria-hidden="true" />
    <div data-access-methods="">
      <AccessAction kind="alternative" onClick={() => choose("email")}>
        <AccessMethodIcon method="email" />
        Correo verificado
      </AccessAction>
      <AccessAction kind="alternative" onClick={() => choose("whatsapp")}>
        <AccessMethodIcon method="whatsapp" />
        WhatsApp
      </AccessAction>
    </div>
  </>
);

type Intent = "signup" | "login";

type SignupDisclosure = Readonly<{
  revision: string;
  policyUrl: string;
}>;

type SignupDisclosureRead = Readonly<{
  disclosure: AsyncResult.AsyncResult<SignupDisclosure, unknown>;
  refresh: () => void;
}>;

const useSignupDisclosure = (): SignupDisclosureRead => {
  const router = useRouter();

  const query = router.options.context.webAuthClient.query(
    "providerAuthentication",
    "disclosure",
    {}
  );

  const result = useAtomValue(query);
  const refresh = useAtomRefresh(query);

  return {
    disclosure: AsyncResult.map(result, (value) => ({
      revision: value.revision,
      policyUrl: value.policy.publicUrl,
    })),
    refresh,
  };
};

const SignupConsent = ({
  signIn,
  disclosure,
  refresh,
}: Readonly<{
  signIn: ProviderSignIn;
  disclosure: AsyncResult.AsyncResult<SignupDisclosure, unknown>;
  refresh: () => void;
}>): JSX.Element => (
  <>
    {AsyncResult.match(disclosure, {
      onInitial: () => <PendingRead label="Cargando información de Consentimiento" />,
      onFailure: () => (
        <>
          <p role="alert">No pudimos cargar el Consentimiento.</p>
          <Button variant="outline" disabled={disclosure.waiting} onClick={refresh}>
            Volver a intentar
          </Button>
        </>
      ),
      onSuccess: () => <ProviderConsentCheck signIn={signIn} />,
    })}
  </>
);

const TokenConfirmation = (): JSX.Element => (
  <>
    <p>Usa la misma cuenta para volver a crear el token con el formulario que ya completaste.</p>
    <a href="/settings/access?resume=pat" className="underline">
      Volver al token
    </a>
  </>
);

const JoinToggle = ({
  intent,
  switchIntent,
}: Readonly<{
  intent: Intent;
  switchIntent: () => void;
}>): JSX.Element => (
  <p data-access-join="">
    {intent === "login" ? "¿Es tu primera vez? " : "¿Ya tienes cuenta? "}
    <AccessAction kind="link" onClick={switchIntent}>
      {intent === "signup" ? "Iniciar sesión" : "Crea tu cuenta"}
    </AccessAction>
  </p>
);

const headingForIntent = (intent: Intent): string =>
  intent === "signup" ? "Crea tu cuenta" : "Entra a tu Fidy";

const gateFor = (
  intent: Intent,
  disclosure: AsyncResult.AsyncResult<SignupDisclosure, unknown>
): ProviderGate =>
  intent === "signup"
    ? ProviderGate.Consent({
        disclosure: AsyncResult.isSuccess(disclosure)
          ? Option.some(disclosure.value)
          : Option.none(),
      })
    : ProviderGate.Open();

const AccountFeedback = ({ signIn }: Readonly<{ signIn: ProviderSignIn }>): JSX.Element => (
  <ProviderFeedback
    signIn={signIn}
    announcePending={false}
    purpose="Account"
    action={Option.none()}
  />
);

const PrincipalAccess = ({
  intent,
  setIntent,
  children,
}: Readonly<{
  intent: Intent;
  setIntent: (intent: Intent) => void;
  children: ReactNode;
}>): JSX.Element => {
  const router = useRouter();
  const { disclosure, refresh } = useSignupDisclosure();

  const settled = useCallback(
    (result: ProviderResult): void => {
      if (ProviderResult.$is("Authenticated")(result)) {
        window.location.assign(destinationAfterLogin(router.state.location.search));
      }
    },
    [router]
  );

  const { mounted, ...signIn } = useProviderSignIn({
    purpose: Option.some(ProviderPurpose.Account({ intent })),
    gate: gateFor(intent, disclosure),
    onSettled: settled,
  });

  const confirmingIdentity = router.state.location.search.resume !== undefined;
  const confirmingToken = router.state.location.search.resume === "pat";

  return (
    <div
      ref={mounted}
      data-access-principal=""
      data-access-signup={intent === "signup" ? "" : undefined}
    >
      <AccessHeading>
        {confirmingIdentity ? "Confirma tu identidad" : headingForIntent(intent)}
      </AccessHeading>
      <p data-access-intro="">
        {intent === "signup" ? "Elige cómo crear tu cuenta." : "Elige cómo iniciar sesión."}
      </p>
      {confirmingToken && <TokenConfirmation />}
      {intent === "signup" && (
        <SignupConsent signIn={signIn} disclosure={disclosure} refresh={refresh} />
      )}
      <AccountFeedback signIn={signIn} />
      <ProviderChoices signIn={signIn} presentation="full" verb="Continuar con" />
      {intent === "login" ? children : null}
      {router.state.location.search.resume === undefined && (
        <JoinToggle
          intent={intent}
          switchIntent={() => {
            signIn.reset();
            setIntent(intent === "signup" ? "login" : "signup");
          }}
        />
      )}
      <ProviderRecoveryCode signIn={signIn} onSaved={() => undefined} />
    </div>
  );
};

const AccessMethods = ({
  pairing,
}: Readonly<{
  pairing: BrowserLoginPresentation;
}>): JSX.Element => {
  const [method, setMethod] = useState<"principal" | "email" | "whatsapp">("principal");
  const [intent, setIntent] = useState<Intent>("login");

  const choose = (next: AccessMethod | "principal"): void => {
    pairing.cancel();
    setMethod(next === "google" || next === "microsoft" ? "principal" : next);

    if (next === "whatsapp") pairing.start();
  };

  return method === "principal" ? (
    <PrincipalAccess intent={intent} setIntent={setIntent}>
      <LoginMethods choose={choose} />
    </PrincipalAccess>
  ) : (
    pairing.render(method, choose)
  );
};

export const LoginPage = (): JSX.Element => (
  <AccessLayout>
    <BrowserLoginPairingFeature>
      {(pairing) => <AccessMethods pairing={pairing} />}
    </BrowserLoginPairingFeature>
  </AccessLayout>
);
