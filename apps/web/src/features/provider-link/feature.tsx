import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Effect, Option, Redacted } from "effect";
import type { Atom } from "effect/reactivity";
import { type JSX, useState } from "react";
import { openProviderPopup } from "@/browser/provider-popup";
import type { AuthenticationProvider, WebAuthClient } from "@/transport/client";
import { Alert, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { type LinkOutcome, linkProvider } from "./link";
import { providerCredentialStanding } from "./state";

type LinkViewState = Readonly<{ status: "idle" | "waiting" | "popupBlocked" }> | LinkOutcome;

type Disclosed = Extract<LinkOutcome, { status: "disclosed" }>;

type LinkCommand = Readonly<{
  provider: AuthenticationProvider;
  popup: Window;
  onOutcome: (outcome: LinkOutcome) => void;
}>;

const feedback: Readonly<Record<Exclude<LinkViewState["status"], "idle" | "disclosed">, string>> = {
  waiting: "Completa el inicio de sesión en la ventana que abrimos.",
  popupBlocked:
    "Tu navegador bloqueó la ventana de inicio de sesión. Permite ventanas emergentes e inténtalo de nuevo.",
  owned: "Esa cuenta ya pertenece a otro usuario de Fidy. Usa otra cuenta de Google o Microsoft.",
  linked: "Tu cuenta de Fidy ya tiene Google o Microsoft vinculado.",
  stale: "Por seguridad, inicia sesión de nuevo antes de vincular tu cuenta.",
  refused: "No pudimos vincular tu cuenta. Inténtalo de nuevo.",
  cancelled: "Cerraste la ventana antes de terminar. Inténtalo de nuevo cuando quieras.",
  uncertain:
    "No pudimos confirmar la vinculación. Si se completó, crea un código de recuperación nuevo en Cuenta.",
};

const reportOutcome =
  (input: LinkCommand) =>
  (outcome: LinkOutcome): Effect.Effect<void> =>
    Effect.sync(() => input.onOutcome(outcome));

const createLinkCommand = (
  webAuthClient: WebAuthClient
): Atom.AtomResultFn<LinkCommand, void, never> =>
  webAuthClient.runtime.fn<LinkCommand>()((input) =>
    linkProvider(webAuthClient, input).pipe(Effect.flatMap(reportOutcome(input)))
  );

const RecoveryCodeDisclosure = ({
  disclosed,
  onSaved,
}: Readonly<{ disclosed: Disclosed; onSaved: () => void }>): JSX.Element => (
  <Alert>
    <AlertTitle>Cuenta vinculada</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>
        Este es tu código de recuperación. Se muestra una sola vez: guárdalo fuera de Fidy y no lo
        compartas.
      </span>
      <code className="break-all text-base font-semibold">{Redacted.value(disclosed.code)}</code>
      <div>
        <Button contentLayout="wrap" onClick={onSaved} type="button">
          Ya lo guardé
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);

const AlreadyLinked = ({
  onAcknowledged,
}: Readonly<{ onAcknowledged: () => void }>): JSX.Element => (
  <Alert>
    <AlertTitle>Cuenta vinculada</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <output>{feedback.linked}</output>
      <div>
        <Button contentLayout="wrap" onClick={onAcknowledged} type="button">
          Entendido
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);

const LinkOffer = ({
  state,
  onStart,
  onDismiss,
}: Readonly<{
  state: Exclude<LinkViewState, Disclosed>;
  onStart: (provider: AuthenticationProvider) => void;
  onDismiss: () => void;
}>): JSX.Element => (
  <Alert>
    <AlertTitle>Protege tu cuenta</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      <span>
        Vincula Google o Microsoft para iniciar sesión en la web y recuperar tu cuenta si pierdes tu
        WhatsApp.
      </span>
      {state.status === "idle" ? null : <output>{feedback[state.status]}</output>}
      <div className="flex flex-wrap gap-2">
        <Button
          contentLayout="wrap"
          disabled={state.status === "waiting"}
          onClick={() => onStart("google")}
          type="button"
        >
          Vincular con Google
        </Button>
        <Button
          contentLayout="wrap"
          disabled={state.status === "waiting"}
          onClick={() => onStart("microsoft")}
          type="button"
          variant="outline"
        >
          Vincular con Microsoft
        </Button>
        <Button
          contentLayout="wrap"
          disabled={state.status === "waiting"}
          onClick={onDismiss}
          type="button"
          variant="link"
        >
          Ahora no
        </Button>
      </div>
    </AlertDescription>
  </Alert>
);

export const ProviderLinkPrompt = (): JSX.Element => {
  const router = useRouter();
  const standing = useAtomValue(providerCredentialStanding);
  const setStanding = useAtomSet(providerCredentialStanding);
  const [dismissed, setDismissed] = useState(false);
  const [state, setState] = useState<LinkViewState>({ status: "idle" });
  const [command] = useState(() => createLinkCommand(router.options.context.webAuthClient));
  const run = useAtomSet(command);

  if (state.status === "disclosed") {
    const saved = (): void => {
      Redacted.wipeUnsafe(state.code);
      setStanding("established");
      setState({ status: "idle" });
    };

    return <RecoveryCodeDisclosure disclosed={state} onSaved={saved} />;
  }

  if (state.status === "linked") {
    return <AlreadyLinked onAcknowledged={() => setState({ status: "idle" })} />;
  }

  if (standing !== "missing" || dismissed) return <></>;

  const start = (provider: AuthenticationProvider): void => {
    if (state.status === "waiting") return;
    const popup = openProviderPopup();

    if (Option.isNone(popup)) {
      setState({ status: "popupBlocked" });

      return;
    }

    setState({ status: "waiting" });
    run({
      provider,
      popup: popup.value,
      onOutcome: (outcome) => {
        if (outcome.status === "linked") setStanding("established");
        setState(outcome);
      },
    });
  };

  return <LinkOffer state={state} onStart={start} onDismiss={() => setDismissed(true)} />;
};

ProviderLinkPrompt.initialValue = (
  standing: "established" | "missing"
): readonly [Atom.Atom<unknown>, unknown] => [providerCredentialStanding, standing];
