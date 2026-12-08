import { InformationCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type JSX, type ReactNode, useId } from "react";
import type { AuthenticationProvider } from "@/transport/client";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { AlertFeedback } from "@/ui/components/alert-feedback";
import { focusAlert } from "@/ui/components/focus-alert";
import { Button } from "@/ui/components/button";
import { AccountProtectionControl } from "@/ui/components/application";
import { PopoverDescription, PopoverHeader, PopoverTitle } from "@/ui/components/popover";
import { ProviderIcon } from "@/ui/components/provider-icon";

export const LinkWaitingFeedback = (): JSX.Element => (
  <AlertFeedback
    feedback={{
      variant: "information",
      title: "Esperando el inicio de sesión",
      description: "Completa el inicio de sesión en la ventana que abrimos.",
    }}
    presentation="pending"
  />
);

export const AlreadyLinked = ({
  onAcknowledged,
}: Readonly<{ onAcknowledged: (origin: Element) => void }>): JSX.Element => (
  <Alert ref={focusAlert} role="note" tabIndex={-1} variant="information">
    <HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.5} aria-hidden="true" />
    <AlertTitle>Cuenta vinculada</AlertTitle>
    <AlertDescription>Tu cuenta de Fidy ya tiene Google o Microsoft vinculado.</AlertDescription>
    <AlertActions>
      <Button
        contentLayout="wrap"
        onClick={(event) => onAcknowledged(event.currentTarget)}
        type="button"
        variant="outline"
      >
        Entendido
      </Button>
    </AlertActions>
  </Alert>
);

const providers: ReadonlyArray<Readonly<{ provider: AuthenticationProvider; label: string }>> = [
  { provider: "google", label: "Vincular con Google" },
  { provider: "microsoft", label: "Vincular con Microsoft" },
];

const LinkActions = ({
  waiting,
  onStart,
  onCancel,
  onDismiss,
}: Readonly<{
  waiting: boolean;
  onStart: (provider: AuthenticationProvider) => void;
  onCancel: () => void;
  onDismiss: (origin: Element) => void;
}>): JSX.Element => (
  <AlertActions className="items-center">
    {providers.map(({ provider, label }) => (
      <Button
        aria-label={label}
        disabled={waiting}
        focusableWhenDisabled
        key={provider}
        onClick={() => onStart(provider)}
        size="icon-round"
        type="button"
        variant="outline"
      >
        <ProviderIcon provider={provider} />
      </Button>
    ))}
    {waiting ? (
      <Button onClick={onCancel} size="inline" type="button" variant="link">
        Cancelar
      </Button>
    ) : (
      <Button
        aria-label="Ahora no vincular una cuenta"
        onClick={(event) => onDismiss(event.currentTarget)}
        size="inline"
        type="button"
        variant="link"
      >
        Ahora no
      </Button>
    )}
  </AlertActions>
);

type LinkOfferProps = Readonly<{
  waiting: boolean;
  feedback: ReactNode;
  onStart: (provider: AuthenticationProvider) => void;
  onCancel: () => void;
  onDismiss: (origin: Element) => void;
}>;

export const LinkOffer = ({
  waiting,
  feedback,
  onStart,
  onCancel,
  onDismiss,
}: LinkOfferProps): JSX.Element => {
  const title = useId();

  return (
    <Alert aria-labelledby={title} role="note">
      <AlertTitle id={title}>{offerTitle}</AlertTitle>
      <AlertDescription>{offerDescription}</AlertDescription>
      {feedback === null ? null : <div className="lg:order-last lg:basis-full">{feedback}</div>}
      <LinkActions waiting={waiting} onStart={onStart} onCancel={onCancel} onDismiss={onDismiss} />
    </Alert>
  );
};

const offerTitle = "Protege tu cuenta";

const offerDescription = "Vincula Google o Microsoft para recuperarla si pierdes tu WhatsApp.";

export const LinkOfferControl = ({
  waiting,
  feedback,
  onStart,
  onCancel,
  onDismiss,
}: LinkOfferProps): JSX.Element => (
  <AccountProtectionControl label={offerTitle}>
    <PopoverHeader>
      <PopoverTitle>{offerTitle}</PopoverTitle>
      <PopoverDescription>{offerDescription}</PopoverDescription>
    </PopoverHeader>
    {feedback}
    <LinkActions waiting={waiting} onStart={onStart} onCancel={onCancel} onDismiss={onDismiss} />
  </AccountProtectionControl>
);
