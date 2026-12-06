import {
  Alert02Icon,
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { Option } from "effect";
import { type JSX, type ReactNode, type RefCallback, useId } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { Spinner } from "@/ui/components/spinner";
import type { Decision, Refusal } from "./connection";

type Feedback = Readonly<{
  variant: "warning" | "destructive" | "information";
  title: string;
  description: string;
}>;

const newCode = "Crea un código nuevo en esta página con «Conectar WhatsApp».";

const feedback: Readonly<Record<Refusal, Feedback>> = {
  expired: {
    variant: "warning",
    title: "El código venció",
    description: "Crea un código nuevo y envíalo desde WhatsApp en menos de 10 minutos.",
  },
  cancelled: {
    variant: "information",
    title: "No conectamos ese WhatsApp",
    description: "Si fue un error, crea un código nuevo en esta página con «Conectar WhatsApp».",
  },
  withdrawn: {
    variant: "information",
    title: "Cancelaste el código",
    description: "Ese código ya no sirve. " + newCode,
  },
  declined: {
    variant: "information",
    title: "Rechazaste la conexión en WhatsApp",
    description: "Respondiste que no en WhatsApp, así que no lo conectamos. " + newCode,
  },
  already_connected: {
    variant: "destructive",
    title: "Ese WhatsApp ya tiene una cuenta",
    description:
      "El WhatsApp desde el que enviaste el código ya está conectado a otra cuenta de Fidy. Envía un código nuevo desde otro WhatsApp.",
  },
  phone_missing: {
    variant: "warning",
    title: "WhatsApp no compartió tu número",
    description:
      "Sin tu número no podemos mostrarte qué WhatsApp vas a conectar, así que no lo conectamos. Envía un código nuevo desde un WhatsApp que comparta su número.",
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
  uncertain: {
    variant: "warning",
    title: "No pudimos confirmar si tu WhatsApp quedó conectado",
    description: "Vuelve a abrir esta página para revisar el estado antes de crear otro código.",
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

const PendingStatus = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => (
  <output className="flex items-center gap-2">
    <Spinner className="size-4" />
    {children}
  </output>
);

const ConnectFeedback = ({ refusal }: Readonly<{ refusal: Refusal }>): JSX.Element => {
  const { variant, title, description } = feedback[refusal];

  return (
    <Alert ref={focusOutcome} tabIndex={-1} variant={variant}>
      <HugeiconsIcon icon={feedbackIcons[variant]} strokeWidth={1.5} aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
      {refusal === "stale" ? (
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
      </AlertDescription>
      {Option.match(refusal, {
        onNone: () => null,
        onSome: (shown) => <ConnectFeedback key={shown} refusal={shown} />,
      })}
      {issuing ? <PendingStatus>Creando tu código…</PendingStatus> : null}
      <AlertActions>
        <Button
          contentLayout="wrap"
          disabled={issuing}
          focusableWhenDisabled
          onClick={onStart}
          type="button"
          variant="outline"
        >
          Conectar WhatsApp
        </Button>
        <Button
          aria-label="Ahora no conectar WhatsApp"
          contentLayout="wrap"
          disabled={issuing}
          focusableWhenDisabled
          onClick={(event) => onDismiss(event.currentTarget)}
          type="button"
          variant="link"
        >
          Ahora no
        </Button>
      </AlertActions>
    </Alert>
  );
};

export const ConnectWaiting = ({
  link,
  message,
  withdrawing,
  onWithdraw,
}: Readonly<{
  link: string;
  message: string;
  withdrawing: boolean;
  onWithdraw: () => void;
}>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="information">
    <HugeiconsIcon icon={InformationCircleIcon} strokeWidth={1.5} aria-hidden="true" />
    <AlertTitle>Envía el código desde WhatsApp</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>
        Abre WhatsApp, envía el mensaje con tu código y toca «Acepto» en la respuesta de Fidy. Esta
        página sigue sola.
      </span>
      <code className="break-all text-sm font-semibold">{message}</code>
      <PendingStatus>
        {withdrawing ? "Cancelando el código…" : "Esperando tu mensaje en WhatsApp…"}
      </PendingStatus>
    </AlertDescription>
    <AlertActions>
      <Button
        contentLayout="wrap"
        nativeButton={false}
        render={<a aria-label="Abrir WhatsApp" href={link} rel="noreferrer" target="_blank" />}
      >
        Abrir WhatsApp
      </Button>
      <Button
        contentLayout="wrap"
        disabled={withdrawing}
        focusableWhenDisabled
        onClick={onWithdraw}
        type="button"
        variant="outline"
      >
        Cancelar
      </Button>
    </AlertActions>
  </Alert>
);

const decidingStatus: Readonly<Record<Exclude<Decision, "withdraw">, string>> = {
  confirm: "Conectando tu WhatsApp…",
  reject: "Cancelando la conexión…",
};

export const ConnectConfirmation = ({
  phoneSuffix,
  deciding,
  onDecide,
}: Readonly<{
  phoneSuffix: string;
  deciding: Option.Option<Exclude<Decision, "withdraw">>;
  onDecide: (decision: Exclude<Decision, "withdraw">) => void;
}>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1}>
    <AlertTitle>Confirma tu WhatsApp</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>¿Conectar el WhatsApp terminado en {phoneSuffix}?</span>
      {Option.match(deciding, {
        onNone: () => null,
        onSome: (decision) => <PendingStatus>{decidingStatus[decision]}</PendingStatus>,
      })}
    </AlertDescription>
    <AlertActions>
      <Button
        contentLayout="wrap"
        disabled={Option.isSome(deciding)}
        focusableWhenDisabled
        onClick={() => onDecide("confirm")}
        type="button"
      >
        Sí, conectar
      </Button>
      <Button
        contentLayout="wrap"
        disabled={Option.isSome(deciding)}
        focusableWhenDisabled
        onClick={() => onDecide("reject")}
        type="button"
        variant="outline"
      >
        No soy yo
      </Button>
    </AlertActions>
  </Alert>
);

export const Connected = ({
  onAcknowledged,
}: Readonly<{ onAcknowledged: (origin: Element) => void }>): JSX.Element => (
  <Alert ref={focusOutcome} role="note" tabIndex={-1} variant="success">
    <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={1.5} aria-hidden="true" />
    <AlertTitle>WhatsApp conectado</AlertTitle>
    <AlertDescription>
      Ya puedes registrar tus gastos escribiéndole a Fidy por WhatsApp.
    </AlertDescription>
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
