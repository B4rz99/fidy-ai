import { type JSX, useState } from "react";
import {
  BrowserLoginPairingFeature,
  type BrowserLoginPresentation,
} from "@/features/browser-login/feature";
import {
  ProviderAuthenticationFeature,
  type ProviderAuthenticationPresentation,
} from "@/features/provider-authentication/feature";
import {
  AccessAction,
  AccessLayout,
  type AccessMethod,
  AccessMethodIcon,
} from "@/ui/components/access";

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

const AccessMethods = ({
  pairing,
  provider,
}: Readonly<{
  pairing: BrowserLoginPresentation;
  provider: ProviderAuthenticationPresentation;
}>): JSX.Element => {
  const [method, setMethod] = useState<"principal" | "email" | "whatsapp">("principal");

  const choose = (next: AccessMethod | "principal"): void => {
    pairing.cancel();

    if (next === "apple" || next === "google" || next === "microsoft") {
      setMethod("principal");
      provider.startLogin(next);
    } else {
      provider.restart();
      setMethod(next);

      if (next === "whatsapp") pairing.start();
    }
  };

  return method === "principal"
    ? provider.render(<LoginMethods choose={choose} />)
    : pairing.render(method, choose);
};

export const LoginPage = (): JSX.Element => (
  <AccessLayout>
    <BrowserLoginPairingFeature>
      {(pairing) => (
        <ProviderAuthenticationFeature>
          {(provider) => <AccessMethods pairing={pairing} provider={provider} />}
        </ProviderAuthenticationFeature>
      )}
    </BrowserLoginPairingFeature>
  </AccessLayout>
);
