import { PendingRead } from "@/ui/components/pending-read";

import type { AuthenticationProvider } from "@/transport/client";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { type JSX, type ReactNode, useState } from "react";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { AccessAction, AccessBack, AccessConsent, AccessHeading } from "@/ui/components/access";
import { ProviderIcon } from "@/ui/components/provider-icon";
import { closeProviderReturn, useProviderAuthentication } from "./controller";

const providers: ReadonlyArray<AuthenticationProvider> = ["apple", "google", "microsoft"];

const providerName: Readonly<Record<AuthenticationProvider, string>> = {
  apple: "Apple",
  google: "Google",
  microsoft: "Microsoft",
};

const canContinue = (intent: "signup" | "login", accepted: boolean, ready: boolean): boolean =>
  intent === "login" || (accepted && ready);

type Authentication = Omit<ReturnType<typeof useProviderAuthentication>, "mounted">;

const ConsentNotice = ({
  accepted,
  setAccepted,
}: Readonly<{ accepted: boolean; setAccepted: (value: boolean) => void }>): JSX.Element => {
  const router = useRouter();

  const query = router.options.context.webAuthClient.query(
    "providerAuthentication",
    "disclosure",
    {}
  );

  const disclosure = useAtomValue(query);
  const refresh = useAtomRefresh(query);

  return (
    <div data-access-consent="">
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
        onSuccess: ({ value }) => (
          <AccessConsent
            accepted={accepted}
            onAcceptedChange={setAccepted}
            policyUrl={value.policy.publicUrl}
          />
        ),
      })}
    </div>
  );
};

type EditingFormProps = Readonly<{
  children: ReactNode;
  intent: "signup" | "login";
  setIntent: (intent: "signup" | "login") => void;
  start: Authentication["start"];
}>;

const EditingForm = ({ intent, setIntent, start, children }: EditingFormProps): JSX.Element => {
  const router = useRouter();

  const disclosure = useAtomValue(
    router.options.context.webAuthClient.query("providerAuthentication", "disclosure", {})
  );

  const [accepted, setAccepted] = useState(false);

  return (
    <>
      {intent === "signup" && <ConsentNotice accepted={accepted} setAccepted={setAccepted} />}
      <div data-access-providers="">
        <p>Continúa con</p>
        <div>
          {providers.map((provider) => (
            <AccessAction
              kind="provider"
              key={provider}
              aria-label={`Continuar con ${providerName[provider]}`}
              title={providerName[provider]}
              disabled={!canContinue(intent, accepted, AsyncResult.isSuccess(disclosure))}
              onClick={() =>
                start(
                  provider,
                  intent,
                  AsyncResult.isSuccess(disclosure) ? disclosure.value.revision : ""
                )
              }
            >
              <ProviderIcon provider={provider} />
            </AccessAction>
          ))}
        </div>
      </div>
      {intent === "login" ? children : null}
      {router.state.location.search.resume === undefined && (
        <p data-access-join="">
          {intent === "login" ? "¿Es tu primera vez? " : "¿Ya tienes cuenta? "}
          <AccessAction
            kind="link"
            onClick={() => {
              setIntent(intent === "signup" ? "login" : "signup");
              setAccepted(false);
            }}
          >
            {intent === "signup" ? "Iniciar sesión" : "Crea tu cuenta"}
          </AccessAction>
        </p>
      )}
    </>
  );
};

const RecoveryStatus = ({
  authentication,
}: Readonly<{ authentication: Authentication }>): JSX.Element => (
  <>
    {authentication.state.status === "recovery" && (
      <>
        <h2>Guarda tu código de recuperación</h2>
        <p>
          Se muestra una sola vez. Guárdalo fuera de Fidy; no lo compartas por WhatsApp ni soporte.
        </p>
        <p className="rounded border p-4 font-mono" aria-label="Código de recuperación">
          {authentication.state.code}
        </p>
        <Button onClick={authentication.acknowledge}>Lo guardé</Button>
      </>
    )}
  </>
);

const AttemptStatus = ({
  authentication,
  setIntent,
  provider,
}: Readonly<{
  provider: AuthenticationProvider;
  authentication: Authentication;
  setIntent: (intent: "signup" | "login") => void;
}>): JSX.Element => (
  <>
    <RecoveryStatus authentication={authentication} />
    {authentication.state.status === "waiting" && (
      <>
        <output>Esperando confirmación…</output>
        <Button variant="outline" onClick={authentication.cancel}>
          Cancelar
        </Button>
      </>
    )}
    <RetryStatus authentication={authentication} provider={provider} />
    {authentication.state.status === "uncertain" && (
      <>
        <p role="alert">
          No pudimos confirmar el acceso. La cuenta podría haberse creado. Inicia sesión con{" "}
          {providerName[provider]} para comprobarlo. El código de recuperación perdido no se vuelve
          a mostrar.
        </p>
        <Button
          onClick={() => {
            setIntent("login");
            authentication.restart();
          }}
        >
          Ir a iniciar sesión
        </Button>
      </>
    )}
  </>
);

const PopupBlocked = ({
  provider,
  retry,
}: Readonly<{ provider: AuthenticationProvider; retry: () => void }>): JSX.Element => (
  <div className="grid justify-items-start gap-4">
    <Alert variant="warning">
      <div className="grid gap-2 p-1.5 text-base">
        <strong className="font-semibold">
          No pudimos abrir la ventana de {providerName[provider]}
        </strong>
        <p>
          Si tu navegador bloqueó la ventana, permite las ventanas emergentes para Fidy y vuelve a
          intentar.
        </p>
      </div>
    </Alert>
    <Button onClick={retry}>Volver a intentar</Button>
  </div>
);

const RetryStatus = ({
  authentication,
  provider,
}: Readonly<{
  authentication: Authentication;
  provider: AuthenticationProvider;
}>): JSX.Element => (
  <>
    {authentication.state.status === "popupBlocked" && (
      <PopupBlocked provider={provider} retry={authentication.retry} />
    )}
    {(authentication.state.status === "refused" || authentication.state.status === "cancelled") && (
      <>
        <p role="alert">
          {authentication.state.status === "cancelled"
            ? "Cancelaste el acceso."
            : "No se completó el acceso. Puedes iniciar un nuevo intento."}
        </p>
        <p>Si sigue abierta, cierra la ventana de {providerName[provider]}.</p>
        <Button onClick={authentication.retry}>Volver a intentar</Button>
      </>
    )}
  </>
);

const ProviderBack = ({
  authentication,
}: Readonly<{ authentication: Authentication }>): JSX.Element =>
  authentication.state.status === "editing" || authentication.state.status === "recovery" ? (
    <></>
  ) : (
    <AccessBack onClick={authentication.restart} />
  );

const ProviderIntroduction = ({
  intent,
  status,
}: Readonly<{
  intent: "signup" | "login";
  status: Authentication["state"]["status"];
}>): JSX.Element => {
  const router = useRouter();
  const confirmingIdentity = router.state.location.search.resume !== undefined;
  const confirmingToken = router.state.location.search.resume === "pat";

  return (
    <>
      <AccessHeading key={status}>
        {confirmingIdentity ? "Confirma tu identidad" : headingForIntent(intent)}
      </AccessHeading>
      {status !== "popupBlocked" && (
        <p data-access-intro="">
          {intent === "signup" ? "Elige cómo crear tu cuenta." : "Elige cómo iniciar sesión."}
        </p>
      )}
      {confirmingToken && (
        <p>
          Usa la misma cuenta para volver a crear el token con el formulario que ya completaste.
        </p>
      )}
      {confirmingToken && (
        <a href="/settings/access?resume=pat" className="underline">
          Volver al token
        </a>
      )}
    </>
  );
};

const ProviderAuthenticationView = ({
  children,
  authentication,
}: Readonly<{
  children: ReactNode;
  authentication: Authentication;
}>): JSX.Element => {
  const [intent, setIntent] = useState<"signup" | "login">("login");

  return (
    <div data-access-principal="" data-access-signup={intent === "signup" ? "" : undefined}>
      <ProviderBack authentication={authentication} />
      <ProviderIntroduction intent={intent} status={authentication.state.status} />
      {authentication.state.status === "editing" ? (
        <EditingForm intent={intent} setIntent={setIntent} start={authentication.start}>
          {children}
        </EditingForm>
      ) : (
        <AttemptStatus
          provider={authentication.provider}
          authentication={authentication}
          setIntent={setIntent}
        />
      )}
    </div>
  );
};

export type ProviderAuthenticationPresentation = Readonly<{
  restart: () => void;
  startLogin: (provider: AuthenticationProvider) => void;
  render: (children: ReactNode) => JSX.Element;
}>;

export const ProviderAuthenticationFeature = ({
  children,
}: Readonly<{
  children: (presentation: ProviderAuthenticationPresentation) => ReactNode;
}>): JSX.Element => {
  const { mounted, ...authentication } = useProviderAuthentication();

  return (
    <div ref={mounted}>
      {children({
        restart: authentication.restart,
        startLogin: (provider) => authentication.start(provider, "login", ""),
        render: (content) => (
          <ProviderAuthenticationView authentication={authentication}>
            {content}
          </ProviderAuthenticationView>
        ),
      })}
    </div>
  );
};

export const ProviderReturnFeature = (): JSX.Element => (
  <main ref={closeProviderReturn}>
    <p>Puedes volver a la ventana de Fidy para continuar.</p>
    <a href="/login">Iniciar sesión</a>
  </main>
);

const headingForIntent = (intent: "signup" | "login"): string =>
  intent === "signup" ? "Crea tu cuenta" : "Entra a tu Fidy";
