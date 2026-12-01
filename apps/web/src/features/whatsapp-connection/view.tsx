import {
  Alert02Icon,
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Option } from "effect";
import { type JSX, type RefCallback, useId } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { Spinner } from "@/ui/components/spinner";
import type { Refusal } from "./connection";

type Feedback = Readonly<{
  variant: "warning" | "destructive" | "information";
  title: string;
  description: string;
}>;

const feedback: Readonly<Record<Refusal, Feedback>> = {
  expired: {
    variant: "warning",
    title: "El código venció",
    description: "Crea un código nuevo y envíalo desde WhatsApp en menos de 10 minutos.",
  },
  cancelled: {
    variant: "information",
    title: "No conectamos ese WhatsApp",
    description: "Si fue un error, crea un código nuevo desde tu WhatsApp.",
  },
  stale: {
    variant: "warning",
    title: "Inicia sesión de nuevo",
    description: "Por seguridad, inicia sesión de nuevo antes de conectar tu WhatsApp.",
  },
  refused: {
    variant: "destructive",
    title: "No pudimos conectar tu WhatsApp",
    description: "Inténtalo de nuevo.",
  },
};

const feedbackIcons: Readonly<Record<Feedback["variant"], IconSvgElement>> = {
  warning: Alert02Icon,
  destructive: AlertCircleIcon,
  information: InformationCircleIcon,
};

const focusOutcome: RefCallback<HTMLDivElement> = (outcome) => {
  outcome?.focus();
};

const ConnectFeedback = ({ refusal }: Readonly<{ refusal: Refusal }>): JSX.Element => {
  const { variant, title, description } = feedback[refusal];

  return (
    <Alert variant={variant}>
      <HugeiconsIcon icon={feedbackIcons[variant]} strokeWidth={1.5} aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
};

export const ConnectOffer = ({
  refusal,
  issuing,
  onStart,
  onDismiss,
}: Readonly<{
  refusal: Option.Option<Refusal>;
  issuing: boolean;
  onStart: () => void;
  onDismiss: (origin: Element) => void;
}>): JSX.Element => {
  const title = useId();

  return (
    <Alert aria-labelledby={title} role="note">
      <AlertTitle id={title}>Conecta tu WhatsApp</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <span>
          Registra tus gastos escribiéndole a Fidy por WhatsApp. Te daremos un código de un solo uso
          que vence en 10 minutos.
        </span>
        {Option.match(refusal, {
          onNone: () => null,
          onSome: (shown) => <ConnectFeedback key={shown} refusal={shown} />,
        })}
        <div className="flex flex-wrap gap-2">
          <Button
            contentLayout="wrap"
            disabled={issuing}
            focusableWhenDisabled
            onClick={onStart}
            type="button"
          >
            {issuing ? <Spinner /> : null}
            Conectar WhatsApp
          </Button>
          <Button
            contentLayout="wrap"
            disabled={issuing}
            focusableWhenDisabled
            onClick={(event) => onDismiss(event.currentTarget)}
            type="button"
            variant="link"
          >
            Ahora no
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
};

export const ConnectWaiting = ({
  link,
  message,
}: Readonly<{ link: string; message: string }>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="pending">
    <Spinner />
    <AlertTitle>Envía el código desde WhatsApp</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>
        Abre WhatsApp, envía el mensaje con tu código y toca «Acepto» en la respuesta de Fidy. Esta
        página sigue sola.
      </span>
      <code className="break-all text-sm font-semibold">{message}</code>
      <div>
        <Button
          contentLayout="wrap"
          nativeButton={false}
          render={<a aria-label="Abrir WhatsApp" href={link} rel="noreferrer" target="_blank" />}
        >
          Abrir WhatsApp
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);

export const ConnectConfirmation = ({
  phoneSuffix,
  deciding,
  onDecide,
}: Readonly<{
  phoneSuffix: Option.Option<string>;
  deciding: boolean;
  onDecide: (decision: "confirm" | "reject") => void;
}>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1}>
    <AlertTitle>Confirma tu WhatsApp</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>
        {Option.match(phoneSuffix, {
          onNone: () => "¿Conectar el WhatsApp desde el que enviaste el código?",
          onSome: (suffix) => `¿Conectar el WhatsApp terminado en ${suffix}?`,
        })}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button
          contentLayout="wrap"
          disabled={deciding}
          focusableWhenDisabled
          onClick={() => onDecide("confirm")}
          type="button"
        >
          Sí, conectar
        </Button>
        <Button
          contentLayout="wrap"
          disabled={deciding}
          focusableWhenDisabled
          onClick={() => onDecide("reject")}
          type="button"
          variant="outline"
        >
          No soy yo
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);

export const Connected = ({
  onAcknowledged,
}: Readonly<{ onAcknowledged: (origin: Element) => void }>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="success">
    <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={1.5} aria-hidden="true" />
    <AlertTitle>WhatsApp conectado</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>Ya puedes registrar tus gastos escribiéndole a Fidy por WhatsApp.</span>
      <div>
        <Button
          contentLayout="wrap"
          onClick={(event) => onAcknowledged(event.currentTarget)}
          type="button"
          variant="outline"
        >
          Entendido
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);
