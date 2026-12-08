import { Alert02Icon, AlertCircleIcon, CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Option, Redacted } from "effect";
import { type JSX, type ReactNode, useId, useState } from "react";
import { sensitiveClipboardLifetime } from "@/browser/sensitive-clipboard";
import { SensitiveClipboardBoundary } from "@/browser/use-sensitive-clipboard";
import { AuthenticationProvider } from "@/transport/client";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Checkbox } from "@/ui/components/checkbox";
import { focusAlert } from "@/ui/components/focus-alert";
import { Button } from "@/ui/components/button";
import { ProviderIcon } from "@/ui/components/provider-icon";
import type { ProviderSignIn } from "./use-provider-sign-in";
import {
  type ProviderIssue,
  type ProviderPurpose,
  ProviderSignInState,
  actionableIssue,
  issueSeverity,
  providerCatalog,
} from "./sign-in";
import "./provider-sign-in.css";

type IssueCopy = Readonly<{ title: string; body: string }>;

const sharedCopy: Readonly<Record<ProviderIssue, IssueCopy>> = {
  popupBlocked: {
    title: "Ventana bloqueada",
    body: "Tu navegador bloqueó la ventana de inicio de sesión. Permite ventanas emergentes e inténtalo de nuevo.",
  },
  cancelled: {
    title: "Acceso cancelado",
    body: "Cancelaste el acceso. Si sigue abierta, cierra la ventana del proveedor; puedes iniciar un nuevo intento.",
  },
  refused: {
    title: "No se completó el acceso",
    body: "Puedes iniciar un nuevo intento.",
  },
  consentWithdrawn: {
    title: "Tratamiento de datos inactivo",
    body: "El tratamiento de datos no está autorizado. Actívalo en la configuración de privacidad y vuelve a intentar.",
  },
  uncertain: {
    title: "No pudimos confirmar el acceso",
    body: "La cuenta podría haberse creado. Inicia sesión para comprobarlo. El código de recuperación perdido no se vuelve a mostrar.",
  },
  owned: {
    title: "Cuenta de otro usuario",
    body: "Esa cuenta ya pertenece a otro usuario de Fidy. Usa otra cuenta de Google o Microsoft.",
  },
  stale: {
    title: "Inicia sesión de nuevo",
    body: "Por seguridad, inicia sesión de nuevo antes de vincular tu cuenta.",
  },
};

const purposeCopy: Readonly<
  Record<ProviderPurpose["_tag"], Partial<Record<ProviderIssue, Partial<IssueCopy>>>>
> = {
  Approval: {
    popupBlocked: {
      body: "No pudimos abrir la ventana del proveedor. Permite ventanas emergentes y vuelve a intentar.",
    },
    cancelled: {
      body: "Cancelaste el acceso. La solicitud sigue disponible; puedes volver a intentar.",
    },
    refused: {
      body: "La solicitud sigue disponible; puedes volver a intentar.",
    },
  },
  Link: {
    cancelled: {
      title: "Vinculación cancelada",
      body: "Cancelaste la vinculación. Si alcanzó a completarse, crea un código de recuperación nuevo en Cuenta.",
    },
    refused: {
      title: "No pudimos vincular tu cuenta",
      body: "Inténtalo de nuevo.",
    },
    uncertain: {
      title: "No pudimos confirmar la vinculación",
      body: "Si se completó, crea un código de recuperación nuevo en Cuenta.",
    },
  },
  Account: {},
};

const issueCopy = (purpose: ProviderPurpose["_tag"], issue: ProviderIssue): IssueCopy => {
  const base = sharedCopy[issue];
  const override = purposeCopy[purpose][issue];

  return { title: override?.title ?? base.title, body: override?.body ?? base.body };
};

const severityPresentation = {
  warning: { variant: "warning", role: "note" },
  error: { variant: "destructive", role: "alert" },
} as const;

export const ProviderFeedback = ({
  signIn,
  announcePending,
  purpose,
  action,
}: Readonly<{
  signIn: ProviderSignIn;
  announcePending: boolean;
  purpose: ProviderPurpose["_tag"];
  action: Option.Option<ReactNode>;
}>): JSX.Element => {
  if (ProviderSignInState.$is("Pending")(signIn.state) && announcePending) {
    return <output data-provider-feedback="">Esperando confirmación…</output>;
  }

  if (!ProviderSignInState.$is("Ready")(signIn.state) || Option.isNone(signIn.state.issue)) {
    return <></>;
  }

  const issue = signIn.state.issue.value;
  const copy = issueCopy(purpose, issue);
  const presentation = severityPresentation[issueSeverity[issue]];

  return (
    <Alert data-provider-feedback="" role={presentation.role} variant={presentation.variant}>
      <HugeiconsIcon
        icon={presentation.variant === "warning" ? Alert02Icon : AlertCircleIcon}
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.body}</AlertDescription>
      {actionableIssue(issue) && Option.isSome(action) ? (
        <AlertActions>{action.value}</AlertActions>
      ) : null}
    </Alert>
  );
};

export const ProviderConsentCheck = ({
  signIn,
}: Readonly<{ signIn: ProviderSignIn }>): JSX.Element => {
  if (Option.isNone(signIn.consent)) return <></>;

  const consent = signIn.consent.value;

  return (
    <label data-provider-consent-check="">
      <Checkbox
        className="mt-1"
        checked={consent.accepted}
        disabled={consent.disabled}
        onCheckedChange={(checked) => consent.accept(checked)}
      />
      <span>
        Acepto el tratamiento de datos descrito en la{" "}
        <a href={consent.policyUrl} target="_blank" rel="noopener noreferrer">
          Política de privacidad
        </a>
        .
      </span>
    </label>
  );
};

type ProviderChoiceState = Readonly<{ disabled: boolean; gated: boolean; waiting: boolean }>;

const choiceState = (
  input: Readonly<{ signIn: ProviderSignIn; provider: AuthenticationProvider }>
): ProviderChoiceState => ({
  disabled: !input.signIn.available,
  gated: !input.signIn.available && ProviderSignInState.$is("Ready")(input.signIn.state),
  waiting:
    ProviderSignInState.$is("Pending")(input.signIn.state) &&
    input.signIn.state.provider === input.provider,
});

export const ProviderChoices = ({
  signIn,
  presentation,
  verb,
}: Readonly<{
  signIn: ProviderSignIn;
  presentation: "full" | "compact";
  verb: "Continuar con" | "Vincular con";
}>): JSX.Element => (
  <div data-provider-choices="" data-presentation={presentation}>
    {AuthenticationProvider.literals.map((provider) => {
      const state = choiceState({ signIn, provider });
      const label = `${verb} ${providerCatalog[provider].label}`;

      if (presentation === "compact") {
        return (
          <Button
            key={provider}
            type="button"
            size="icon-round"
            variant="outline"
            data-provider-choice=""
            data-presentation="compact"
            data-gated={state.gated ? "" : undefined}
            aria-label={label}
            aria-busy={state.waiting || undefined}
            title={label}
            disabled={state.disabled}
            onClick={() => signIn.choose(provider)}
          >
            <ProviderIcon provider={provider} />
          </Button>
        );
      }

      return (
        <Button
          key={provider}
          type="button"
          variant="ghost"
          data-provider-choice=""
          data-presentation="full"
          data-gated={state.gated ? "" : undefined}
          aria-busy={state.waiting || undefined}
          disabled={state.disabled}
          onClick={() => signIn.choose(provider)}
        >
          <ProviderIcon provider={provider} />
          {state.waiting ? "Esperando confirmación…" : label}
        </Button>
      );
    })}
  </div>
);

export const ProviderSignInRegion = ({
  signIn,
  title,
  description,
  presentation,
  verb,
  purpose,
  action,
  children,
}: Readonly<{
  signIn: ProviderSignIn;
  title: string;
  description: ReactNode;
  presentation: "full" | "compact";
  verb: "Continuar con" | "Vincular con";
  purpose: ProviderPurpose["_tag"];
  action: Option.Option<ReactNode>;
  children: ReactNode;
}>): JSX.Element => {
  const id = useId();

  return (
    <section data-provider-sign-in-region="" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {description === null ? null : <p>{description}</p>}
      <ProviderConsentCheck signIn={signIn} />
      <ProviderFeedback signIn={signIn} announcePending={false} purpose={purpose} action={action} />
      <ProviderChoices signIn={signIn} presentation={presentation} verb={verb} />
      {children}
    </section>
  );
};

export const ProviderRecoveryCode = ({
  signIn,
  onSaved,
}: Readonly<{
  signIn: ProviderSignIn;
  onSaved: (origin: Element) => void;
}>): JSX.Element => {
  const [copied, setCopied] = useState(false);

  if (!ProviderSignInState.$is("Disclosed")(signIn.state)) return <></>;

  const code = signIn.state.code;

  return (
    <SensitiveClipboardBoundary className={Option.none()} lifetime={sensitiveClipboardLifetime}>
      {(clipboard) => (
        <Alert ref={focusAlert} role="note" tabIndex={-1} variant="success">
          <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={1.5} aria-hidden="true" />
          <AlertTitle>Guarda tu código de recuperación</AlertTitle>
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
              onClick={(event) => {
                signIn.acknowledge();
                onSaved(event.currentTarget);
              }}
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
