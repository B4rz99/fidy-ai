import { CheckmarkCircle02Icon, InformationCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Option, Redacted } from "effect";
import { type JSX, useId, useState } from "react";
import { sensitiveClipboardLifetime } from "@/browser/sensitive-clipboard";
import { SensitiveClipboardBoundary } from "@/browser/use-sensitive-clipboard";
import type { AuthenticationProvider, BackupRecoveryCode } from "@/transport/client";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/ui/components/alert";
import {
  AlertFeedback,
  type Feedback,
  type FeedbackPresentation,
} from "@/ui/components/alert-feedback";
import { focusAlert } from "@/ui/components/focus-alert";
import { Button } from "@/ui/components/button";
import { AccountProtectionControl } from "@/ui/components/application";
import { PopoverDescription, PopoverHeader, PopoverTitle } from "@/ui/components/popover";
import { ProviderIcon } from "@/ui/components/provider-icon";

export type FeedbackStatus =
  | "waiting"
  | "popupBlocked"
  | "owned"
  | "stale"
  | "refused"
  | "cancelled"
  | "uncertain";

const feedback: Readonly<Record<FeedbackStatus, Feedback>> = {
  waiting: {
    variant: "information",
    title: "Esperando el inicio de sesión",
    description: "Completa el inicio de sesión en la ventana que abrimos.",
  },
  popupBlocked: {
    variant: "warning",
    title: "Ventana bloqueada",
    description:
      "Tu navegador bloqueó la ventana de inicio de sesión. Permite ventanas emergentes e inténtalo de nuevo.",
  },
  owned: {
    variant: "destructive",
    title: "Cuenta de otro usuario",
    description:
      "Esa cuenta ya pertenece a otro usuario de Fidy. Usa otra cuenta de Google o Microsoft.",
  },
  stale: {
    variant: "warning",
    title: "Inicia sesión de nuevo",
    description: "Por seguridad, inicia sesión de nuevo antes de vincular tu cuenta.",
  },
  refused: {
    variant: "destructive",
    title: "No pudimos vincular tu cuenta",
    description: "Inténtalo de nuevo.",
  },
  cancelled: {
    variant: "warning",
    title: "Vinculación cancelada",
    description:
      "Cancelaste la vinculación. Si alcanzó a completarse, crea un código de recuperación nuevo en Cuenta.",
  },
  uncertain: {
    variant: "warning",
    title: "No pudimos confirmar la vinculación",
    description: "Si se completó, crea un código de recuperación nuevo en Cuenta.",
  },
};

const providers: ReadonlyArray<Readonly<{ provider: AuthenticationProvider; label: string }>> = [
  { provider: "google", label: "Vincular con Google" },
  { provider: "microsoft", label: "Vincular con Microsoft" },
];

export const RecoveryCodeDisclosure = ({
  code,
  onSaved,
}: Readonly<{
  code: Redacted.Redacted<BackupRecoveryCode>;
  onSaved: (origin: Element) => void;
}>): JSX.Element => {
  const [copied, setCopied] = useState(false);

  return (
    <SensitiveClipboardBoundary className={Option.none()} lifetime={sensitiveClipboardLifetime}>
      {(clipboard) => (
        <Alert ref={focusAlert} role="note" tabIndex={-1} variant="success">
          <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={1.5} aria-hidden="true" />
          <AlertTitle>Cuenta vinculada</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span>
              Este es tu código de recuperación. Se muestra una sola vez: guárdalo fuera de Fidy y
              no lo compartas.
            </span>
            <code className="break-all text-base font-semibold">{Redacted.value(code)}</code>
          </AlertDescription>
          <AlertActions>
            <Button
              contentLayout="wrap"
              onClick={() => {
                clipboard.copy(Redacted.value(code), () => setCopied(true));
              }}
              type="button"
              variant="outline"
            >
              {copied ? "Copiado" : "Copiar código"}
            </Button>
            <Button
              contentLayout="wrap"
              onClick={(event) => onSaved(event.currentTarget)}
              type="button"
            >
              Ya lo guardé
            </Button>
          </AlertActions>
        </Alert>
      )}
    </SensitiveClipboardBoundary>
  );
};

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

const linkPresentation: Readonly<Record<FeedbackStatus, FeedbackPresentation>> = {
  waiting: "pending",
  popupBlocked: "plain",
  owned: "plain",
  stale: "stale",
  refused: "plain",
  cancelled: "plain",
  uncertain: "plain",
};

const LinkFeedback = ({ status }: Readonly<{ status: FeedbackStatus }>): JSX.Element => (
  <AlertFeedback feedback={feedback[status]} presentation={linkPresentation[status]} />
);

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

export const LinkOffer = ({
  status,
  onStart,
  onCancel,
  onDismiss,
}: Readonly<{
  status: "idle" | FeedbackStatus;
  onStart: (provider: AuthenticationProvider) => void;
  onCancel: () => void;
  onDismiss: (origin: Element) => void;
}>): JSX.Element => {
  const title = useId();

  return (
    <Alert aria-labelledby={title} role="note">
      <AlertTitle id={title}>{offerTitle}</AlertTitle>
      <AlertDescription>{offerDescription}</AlertDescription>
      {status === "idle" ? null : (
        <div className="lg:order-last lg:basis-full">
          <LinkFeedback key={status} status={status} />
        </div>
      )}
      <LinkActions
        waiting={status === "waiting"}
        onStart={onStart}
        onCancel={onCancel}
        onDismiss={onDismiss}
      />
    </Alert>
  );
};

const offerTitle = "Protege tu cuenta";

const offerDescription = "Vincula Google o Microsoft para recuperarla si pierdes tu WhatsApp.";

export const LinkOfferControl = ({
  status,
  onStart,
  onCancel,
  onDismiss,
}: Readonly<{
  status: "idle" | FeedbackStatus;
  onStart: (provider: AuthenticationProvider) => void;
  onCancel: () => void;
  onDismiss: (origin: Element) => void;
}>): JSX.Element => (
  <AccountProtectionControl label={offerTitle}>
    <PopoverHeader>
      <PopoverTitle>{offerTitle}</PopoverTitle>
      <PopoverDescription>{offerDescription}</PopoverDescription>
    </PopoverHeader>
    {status === "idle" ? null : <LinkFeedback key={status} status={status} />}
    <LinkActions
      waiting={status === "waiting"}
      onStart={onStart}
      onCancel={onCancel}
      onDismiss={onDismiss}
    />
  </AccountProtectionControl>
);
