import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Effect, Option, Redacted } from "effect";
import type { Atom } from "effect/reactivity";
import { type JSX, useState } from "react";
import { openProviderPopup } from "@/browser/provider-popup";
import type { AuthenticationProvider, WebAuthClient } from "@/transport/client";
import { ApplicationNotice } from "@/ui/components/application";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";
import { type LinkOutcome, linkProvider } from "./link";
import { providerCredentialStanding } from "./state";
import { AlreadyLinked, LinkOffer, RecoveryCodeDisclosure } from "./view";

type LinkViewState = Readonly<{ status: "idle" | "waiting" | "popupBlocked" }> | LinkOutcome;

type LinkCommand = Readonly<{
  provider: AuthenticationProvider;
  popup: Window;
  onOutcome: (outcome: LinkOutcome) => void;
}>;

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

export const ProviderLinkPrompt = (): JSX.Element => {
  const router = useRouter();
  const standing = useAtomValue(providerCredentialStanding);
  const setStanding = useAtomSet(providerCredentialStanding);
  const [dismissed, setDismissed] = useState(false);
  const [state, setState] = useState<LinkViewState>({ status: "idle" });
  const [command] = useState(() => createLinkCommand(router.options.context.webAuthClient));
  const run = useAtomSet(command);

  if (state.status === "disclosed") {
    const saved = (origin: Element): void => {
      focusWorkspaceHeading(origin);
      Redacted.wipeUnsafe(state.code);
      setStanding("established");
      setState({ status: "idle" });
    };

    return (
      <ApplicationNotice>
        <RecoveryCodeDisclosure code={state.code} onSaved={saved} />
      </ApplicationNotice>
    );
  }

  if (state.status === "linked") {
    const acknowledged = (origin: Element): void => {
      focusWorkspaceHeading(origin);
      setState({ status: "idle" });
    };

    return (
      <ApplicationNotice>
        <AlreadyLinked onAcknowledged={acknowledged} />
      </ApplicationNotice>
    );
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

  const dismiss = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    setDismissed(true);
  };

  return (
    <ApplicationNotice>
      <LinkOffer status={state.status} onStart={start} onDismiss={dismiss} />
    </ApplicationNotice>
  );
};

ProviderLinkPrompt.initialValue = (
  standing: "established" | "missing"
): readonly [Atom.Atom<unknown>, unknown] => [providerCredentialStanding, standing];
