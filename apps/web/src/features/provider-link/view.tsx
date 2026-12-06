import {
  Alert02Icon,
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Option, Redacted } from "effect";
import { type JSX, type RefCallback, useId, useState } from "react";
import { sensitiveClipboardLifetime } from "@/browser/sensitive-clipboard";
import { SensitiveClipboardBoundary } from "@/browser/use-sensitive-clipboard";
import type { AuthenticationProvider, BackupRecoveryCode } from "@/transport/client";
import { Link } from "@tanstack/react-router";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { ProviderIcon } from "@/ui/components/provider-icon";
import { Spinner } from "@/ui/components/spinner";

export type FeedbackStatus =
  | "waiting"
  | "popupBlocked"
  | "owned"
  | "stale"
  | "refused"
  | "cancelled"
  | "uncertain";

type Feedback = Readonly<{
  variant: "warning" | "destructive" | "information";
  title: string;
  description: string;
}>;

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
    variant: "information",
    title: "Vinculación cancelada",
    description: "Cerraste la ventana antes de terminar. Inténtalo de nuevo cuando quieras.",
  },
  uncertain: {
    variant: "warning",
    title: "No pudimos confirmar la vinculación",
    description: "Si se completó, crea un código de recuperación nuevo en Cuenta.",
  },
};

const feedbackIcons: Readonly<Record<Feedback["variant"], IconSvgElement>> = {
  warning: Alert02Icon,
  destructive: AlertCircleIcon,
  information: InformationCircleIcon,
};

const providers: ReadonlyArray<Readonly<{ provider: AuthenticationProvider; label: string }>> = [
  { provider: "google", label: "Vincular con Google" },
  { provider: "microsoft", label: "Vincular con Microsoft" },
];

const focusOutcome: RefCallback<HTMLDivElement> = (outcome) => {
  outcome?.focus();
};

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
        <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="success">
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
  <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="information">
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

const LinkFeedback = ({ status }: Readonly<{ status: FeedbackStatus }>): JSX.Element => {
  const { variant, title, description } = feedback[status];

  return (
    <Alert role={status === "waiting" ? "status" : "alert"} variant={variant}>
      {status === "waiting" ? (
        <Spinner className="size-4" />
      ) : (
        <HugeiconsIcon icon={feedbackIcons[variant]} strokeWidth={1.5} aria-hidden="true" />
      )}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
      {status === "stale" ? (
        <AlertActions>
          <Button
            contentLayout="wrap"
            nativeButton={false}
            render={<Link to="/login" reloadDocument />}
            variant="outline"
          >
            Iniciar sesión de nuevo
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
};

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
  const waiting = status === "waiting";

  return (
    <Alert aria-labelledby={title} role="note">
      <AlertTitle id={title}>Protege tu cuenta</AlertTitle>
      <AlertDescription>
        Vincula Google o Microsoft para iniciar sesión en la web y recuperar tu cuenta si pierdes tu
        WhatsApp.
      </AlertDescription>
      {status === "idle" ? null : <LinkFeedback key={status} status={status} />}
      <AlertActions>
        {providers.map(({ provider, label }) => (
          <Button
            contentLayout="wrap"
            disabled={waiting}
            focusableWhenDisabled
            key={provider}
            onClick={() => onStart(provider)}
            type="button"
            variant="outline"
          >
            <ProviderIcon provider={provider} />
            {label}
          </Button>
        ))}
        {waiting ? (
          <Button contentLayout="wrap" onClick={onCancel} type="button" variant="link">
            Cancelar
          </Button>
        ) : (
          <Button
            aria-label="Ahora no vincular una cuenta"
            contentLayout="wrap"
            onClick={(event) => onDismiss(event.currentTarget)}
            type="button"
            variant="link"
          >
            Ahora no
          </Button>
        )}
      </AlertActions>
    </Alert>
  );
};
