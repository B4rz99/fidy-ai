import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Effect, Option, Redacted } from "effect";
import { Atom } from "effect/reactivity";
import { type JSX, useState } from "react";
import { type ProviderPoll, closeProviderPopup, openProviderPopup } from "@/browser/provider-popup";
import type { AuthenticationProvider, WebAuthClient } from "@/transport/client";
import { ApplicationNotice } from "@/ui/components/application";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";
import { type LinkOutcome, linkProvider } from "./link";
import { type ProviderPolling, providerCredentialStanding, providerPolling } from "./state";
import { useDesktopViewport } from "@/browser/desktop-viewport";
import { readLinkOfferDismissed, rememberLinkOfferDismissed } from "@/browser/link-offer-dismissal";
import { AlreadyLinked, LinkOffer, LinkOfferControl, RecoveryCodeDisclosure } from "./view";

type LinkViewState =
  | Readonly<{ status: "idle" | "popupBlocked" }>
  | Readonly<{ status: "waiting"; popup: Window }>
  | LinkOutcome;

type LinkCommand = Readonly<{
  provider: AuthenticationProvider;
  popup: Window;
  poll: ProviderPoll;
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

type LinkActions = Readonly<{
  start: (provider: AuthenticationProvider) => void;
  cancel: () => void;
  dismiss: (origin: Element) => void;
}>;

const useLinkActions = ({
  state,
  setState,
  run,
  setStanding,
  setDismissed,
  polling,
}: Readonly<{
  state: LinkViewState;
  setState: (value: LinkViewState) => void;
  run: (input: LinkCommand | typeof Atom.Interrupt) => void;
  setStanding: (standing: "established" | "missing") => void;
  setDismissed: (dismissed: boolean) => void;
  polling: Option.Option<ProviderPolling>;
}>): LinkActions => {
  const start = (provider: AuthenticationProvider): void => {
    if (state.status === "waiting" || Option.isNone(polling)) return;
    const popup = openProviderPopup();

    if (Option.isNone(popup)) {
      setState({ status: "popupBlocked" });

      return;
    }

    setState({ status: "waiting", popup: popup.value });
    run({
      provider,
      popup: popup.value,
      poll: polling.value.makePoll(),
      onOutcome: (outcome) => {
        if (outcome.status === "linked") setStanding("established");
        setState(outcome);
      },
    });
  };

  const cancel = (): void => {
    if (state.status !== "waiting") return;
    run(Atom.Interrupt);
    closeProviderPopup(state.popup);
    setState({ status: "cancelled" });
  };

  const dismiss = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    rememberLinkOfferDismissed();
    setDismissed(true);
  };

  return { start, cancel, dismiss };
};

export const ProviderLinkPrompt = (): JSX.Element => {
  const router = useRouter();
  const polling = useAtomValue(providerPolling);
  const standing = useAtomValue(providerCredentialStanding);
  const setStanding = useAtomSet(providerCredentialStanding);
  const [dismissed, setDismissed] = useState(readLinkOfferDismissed);
  const desktop = useDesktopViewport();
  const [state, setState] = useState<LinkViewState>({ status: "idle" });
  const [command] = useState(() => createLinkCommand(router.options.context.webAuthClient));
  const run = useAtomSet(command);

  const { start, cancel, dismiss } = useLinkActions({
    state,
    setState,
    run,
    setStanding,
    setDismissed,
    polling,
  });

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

  if (standing !== "missing" || dismissed || Option.isNone(polling)) return <></>;

  if (desktop) {
    return (
      <LinkOfferControl
        status={state.status}
        onStart={start}
        onCancel={cancel}
        onDismiss={dismiss}
      />
    );
  }

  return (
    <ApplicationNotice>
      <LinkOffer status={state.status} onStart={start} onCancel={cancel} onDismiss={dismiss} />
    </ApplicationNotice>
  );
};

ProviderLinkPrompt.initialValues = ({
  standing,
  makePoll,
}: Readonly<{
  standing: "established" | "missing";
  makePoll: () => ProviderPoll;
}>): ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]> => [
  [providerCredentialStanding, standing],
  [providerPolling, Option.some({ makePoll })],
];
