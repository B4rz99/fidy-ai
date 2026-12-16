import { EmailAddress } from "@/transport/client";
import { DateTime, Option, Predicate, Schema } from "effect";
import { type FormEvent, type JSX, type ReactNode, useState, useSyncExternalStore } from "react";
import {
  AccessAction,
  AccessAlternatives,
  AccessBack,
  AccessCode,
  AccessHeading,
  AccessInput,
  type AccessMethod,
} from "@/ui/components/access";
import { Spinner } from "@/ui/components/spinner";
import { readEmailVerificationCode } from "./email-code";
import {
  type BrowserLoginPairing as PairingController,
  BrowserLoginPairingViewState as PairingState,
  invalidPairingMessage,
  useBrowserLoginPairing,
} from "./pairing-controller";
import { browserLoginPairingWhatsAppUrl } from "./whatsapp-link";

type BrowserLoginPairing = Omit<PairingController, "mounted">;

const millisecondsPerSecond = 1000;

const secondsPerMinute = 60;

const subscribeClock = (changed: () => void): (() => void) => {
  const timer = window.setInterval(changed, millisecondsPerSecond);

  return () => window.clearInterval(timer);
};

const currentSecond = (): number =>
  Math.floor(DateTime.toEpochMillis(DateTime.nowUnsafe()) / millisecondsPerSecond);

const Remaining = ({ deadline }: Readonly<{ deadline: number }>): JSX.Element => {
  const now = useSyncExternalStore(subscribeClock, currentSecond);
  const remaining = Math.max(0, Math.ceil(deadline / millisecondsPerSecond) - now);

  return (
    <>
      {Math.floor(remaining / secondsPerMinute)
        .toString()
        .padStart(2, "0")}
      :{(remaining % secondsPerMinute).toString().padStart(2, "0")}
    </>
  );
};

const EmailForm = ({ pairing }: Readonly<{ pairing: BrowserLoginPairing }>): JSX.Element => {
  const busy =
    PairingState.$is("Starting")(pairing.state) ||
    (PairingState.$is("AwaitingApproval")(pairing.state) && pairing.state.emailStep === "sending");

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    const email = Schema.decodeUnknownOption(EmailAddress)(
      new FormData(event.currentTarget).get("email")
    );

    if (Option.isSome(email)) pairing.requestEmail(email.value);
  };

  return (
    <>
      <AccessHeading method="email">Entra con tu correo</AccessHeading>
      <p data-access-intro="">Usa el correo que ya verificaste en Fidy.</p>
      <form onSubmit={submit}>
        <label htmlFor="browser-login-email">Correo verificado</label>
        <AccessInput
          autoComplete="email"
          id="browser-login-email"
          name="email"
          placeholder="tu@correo.com"
          required
          type="email"
          disabled={busy}
        />
        <p data-access-helper="">
          Puede ser distinto del correo de Apple, Google o Microsoft con el que creaste tu cuenta.
        </p>
        <AccessAction kind="primary" disabled={busy} type="submit">
          {busy ? <Spinner /> : null}Enviar código
        </AccessAction>
      </form>
    </>
  );
};

const EmailCodeActions = ({
  pairing,
  busy,
  deadline,
}: Readonly<{
  pairing: BrowserLoginPairing;
  busy: boolean;
  deadline: number;
}>): JSX.Element => {
  const now = useSyncExternalStore(subscribeClock, currentSecond);

  return (
    <div data-access-meta="">
      {deadline > now * millisecondsPerSecond ? (
        <span>
          Podrás reenviarlo en <Remaining deadline={deadline} />
        </span>
      ) : (
        <AccessAction kind="link" disabled={busy} onClick={pairing.resendEmail} type="button">
          Reenviar código
        </AccessAction>
      )}
      <AccessAction kind="link" disabled={busy} onClick={pairing.cancel} type="button">
        Cambiar correo
      </AccessAction>
    </div>
  );
};

const codeErrorId = "browser-login-code-error";

type CodeProblem = "none" | "malformed" | "rejected";

const codeProblemMessage = {
  malformed:
    "Ese código no está completo o tiene caracteres que no usamos. Revísalo o solicita uno nuevo.",
  rejected: "No pudimos validar ese código. Revísalo o solicita uno nuevo.",
} as const;

const codeProblem = (malformed: boolean, rejected: boolean): CodeProblem => {
  if (malformed) {
    return "malformed";
  }

  return rejected ? "rejected" : "none";
};

const EmailCodeField = ({
  busy,
  problem,
  edited,
}: Readonly<{
  busy: boolean;
  problem: CodeProblem;
  edited: () => void;
}>): JSX.Element => (
  <>
    <label htmlFor="browser-login-email-code">Código del correo</label>
    <AccessInput
      id="browser-login-email-code"
      name="combinedCode"
      autoCapitalize="characters"
      autoComplete="one-time-code"
      placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
      disabled={busy}
      required
      onChange={edited}
      aria-invalid={problem !== "none"}
      aria-describedby={problem === "none" ? "browser-login-code-help" : codeErrorId}
    />
    <p data-access-helper="" id="browser-login-code-help">
      Pega el código de 24 caracteres, con o sin guiones.
    </p>
    {problem === "none" ? null : (
      <p role="alert" id={codeErrorId} data-access-error="">
        {codeProblemMessage[problem]}
      </p>
    )}
  </>
);

const EmailCodeForm = ({ pairing }: Readonly<{ pairing: BrowserLoginPairing }>): JSX.Element => {
  const [malformed, setMalformed] = useState(false);

  if (!PairingState.$is("AwaitingApproval")(pairing.state)) return <></>;
  const { emailStep, emailRetryAt } = pairing.state;
  const busy = emailStep === "submitting" || emailStep === "sending";

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("combinedCode");

    if (!Schema.is(Schema.instanceOf(HTMLInputElement))(input)) return;
    Option.match(readEmailVerificationCode(input.value), {
      onNone: () => {
        setMalformed(true);
        input.focus();
      },
      onSome: (code) => {
        input.value = code;
        pairing.completeEmail(code);
      },
    });
  };

  return (
    <>
      <AccessHeading method="email">Revisa tu correo</AccessHeading>
      <p data-access-intro="">
        Si tu correo está verificado en Fidy, recibirás un código para entrar.
      </p>
      <form onSubmit={submit}>
        <EmailCodeField
          busy={busy}
          problem={codeProblem(malformed, emailStep === "rejected")}
          edited={() => setMalformed(false)}
        />
        <AccessAction kind="primary" disabled={busy} type="submit">
          {busy ? <Spinner /> : null}Confirmar y entrar
        </AccessAction>
        <EmailCodeActions pairing={pairing} busy={busy} deadline={emailRetryAt} />
      </form>
    </>
  );
};

type PairingViewProps = Readonly<{
  method: "email" | "whatsapp";
  pairing: BrowserLoginPairing;
  choose: (method: AccessMethod | "principal") => void;
}>;

const terminalPairingCopy = {
  Expired: {
    heading: "El código venció",
    message: "La solicitud de acceso ya no está activa. Genera otro código para continuar.",
    action: "Generar otro código",
  },
  Invalid: {
    heading: "Acceso no autorizado",
    message: invalidPairingMessage,
    action: "Iniciar otra solicitud",
  },
  Uncertain: {
    heading: "No pudimos confirmar el acceso",
    message:
      "La solicitud pudo haberse completado. Para continuar, inicia otra solicitud de acceso.",
    action: "Iniciar otra solicitud",
  },
} as const;

const isTerminalPairing = Predicate.or(
  PairingState.$is("Expired"),
  Predicate.or(PairingState.$is("Invalid"), PairingState.$is("Uncertain"))
);

const TerminalStatus = ({ method, pairing, choose }: PairingViewProps): JSX.Element => {
  const { state } = pairing;

  if (!isTerminalPairing(state)) return <></>;

  const copy = terminalPairingCopy[state._tag];

  return (
    <>
      <AccessHeading method={method}>{copy.heading}</AccessHeading>
      <p data-access-intro="">{copy.message}</p>
      {PairingState.$is("Expired")(state) && method === "whatsapp" ? (
        <AccessCode code={state.publicCode} expired />
      ) : null}
      <AccessAction kind="primary" onClick={() => choose(method)}>
        {copy.action}
      </AccessAction>
    </>
  );
};

const WhatsAppStatus = ({ pairing }: Pick<PairingViewProps, "pairing">): JSX.Element => {
  const { state } = pairing;

  return (
    <>
      <AccessHeading method="whatsapp">
        Confirma por <span className="sr-only">WhatsApp</span>
      </AccessHeading>
      <p data-access-intro="">
        Abre el chat de Fidy desde el WhatsApp que ya tienes vinculado y confirma este código.
      </p>
      {PairingState.$is("AwaitingApproval")(state) ? (
        <>
          <AccessCode code={state.publicCode} expired={false} />
          <div data-access-meta="">
            Válido durante <Remaining deadline={state.expiresAt} />
          </div>
          <AccessAction
            kind="primary"
            aria-label="Abrir WhatsApp"
            nativeButton={false}
            render={
              <a
                aria-label="Abrir WhatsApp"
                href={browserLoginPairingWhatsAppUrl(state.publicCode)}
                rel="noreferrer"
              />
            }
          >
            Abrir WhatsApp
          </AccessAction>
          <p data-access-wait="" aria-live="polite">
            Esperando tu confirmación
          </p>
          <p data-access-helper="">Esta página continuará cuando apruebes el acceso.</p>
        </>
      ) : (
        <output>
          <Spinner /> Iniciando vinculación segura…
        </output>
      )}
    </>
  );
};

const PairingContent = (props: PairingViewProps): JSX.Element => {
  const { method, pairing } = props;
  const { state } = pairing;

  if (isTerminalPairing(state)) {
    return <TerminalStatus {...props} />;
  }

  if (method === "whatsapp") return <WhatsAppStatus pairing={pairing} />;

  if (
    PairingState.$is("AwaitingApproval")(state) &&
    state.emailStep !== "ready" &&
    state.emailStep !== "sending"
  ) {
    return <EmailCodeForm pairing={pairing} />;
  }

  return <EmailForm pairing={pairing} />;
};

const PairingView = (props: PairingViewProps): JSX.Element => (
  <div data-access-flow="">
    <AccessBack onClick={() => props.choose("principal")} />
    <PairingContent {...props} />
    <AccessAlternatives exclude={props.method} choose={props.choose} />
  </div>
);

export type BrowserLoginPresentation = Readonly<{
  start: () => void;
  cancel: () => void;
  render: (
    method: "email" | "whatsapp",
    choose: (method: AccessMethod | "principal") => void
  ) => JSX.Element;
}>;

export const BrowserLoginPairingFeature = ({
  children,
}: Readonly<{
  children: (presentation: BrowserLoginPresentation) => ReactNode;
}>): JSX.Element => {
  const { mounted, ...pairing } = useBrowserLoginPairing();

  return (
    <div ref={mounted}>
      {children({
        start: pairing.start,
        cancel: pairing.cancel,
        render: (method, choose) => (
          <PairingView key={method} method={method} choose={choose} pairing={pairing} />
        ),
      })}
    </div>
  );
};
