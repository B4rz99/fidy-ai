import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Option, Redacted } from "effect";
import type { Atom } from "effect/reactivity";
import { type JSX, type ReactNode, useCallback, useState } from "react";
import {
  ProviderFeedback,
  ProviderGate,
  ProviderPurpose,
  ProviderRecoveryCode,
  ProviderResult,
  ProviderSignInState,
  useProviderSignIn,
} from "@/features/provider-sign-in/code";
import type { ProviderSignIn } from "@/features/provider-sign-in/code";
import type { BackupRecoveryCode } from "@/transport/client";
import { ApplicationNotice } from "@/ui/components/application";
import { Button } from "@/ui/components/button";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";
import { useDesktopViewport } from "@/browser/desktop-viewport";
import { readLinkOfferDismissed, rememberLinkOfferDismissed } from "@/browser/link-offer-dismissal";
import { providerCredentialStanding } from "./state";
import { AlreadyLinked, LinkOffer, LinkOfferControl, LinkWaitingFeedback } from "./view";

const signInAgain = (
  <Button
    contentLayout="wrap"
    nativeButton={false}
    render={<Link to="/login" reloadDocument />}
    variant="outline"
  >
    Iniciar sesión de nuevo
  </Button>
);

const linkFeedback = (signIn: ProviderSignIn): ReactNode => {
  if (ProviderSignInState.$is("Pending")(signIn.state)) {
    return <LinkWaitingFeedback key="waiting" />;
  }

  if (ProviderSignInState.$is("Ready")(signIn.state) && Option.isSome(signIn.state.issue)) {
    return (
      <ProviderFeedback
        key={signIn.state.issue.value}
        signIn={signIn}
        announcePending={false}
        purpose="Link"
        action={Option.some(signInAgain)}
      />
    );
  }

  return null;
};

const disclosureContent = (
  signIn: ProviderSignIn,
  code: Redacted.Redacted<BackupRecoveryCode>,
  established: () => void
): ReactNode => {
  const saved = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    Redacted.wipeUnsafe(code);
    established();
  };

  return (
    <ApplicationNotice>
      <ProviderRecoveryCode signIn={signIn} onSaved={saved} />
    </ApplicationNotice>
  );
};

const alreadyLinkedContent = (signIn: ProviderSignIn): ReactNode => {
  const acknowledged = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    signIn.reset();
  };

  return (
    <ApplicationNotice>
      <AlreadyLinked onAcknowledged={acknowledged} />
    </ApplicationNotice>
  );
};

const offerContent = (
  signIn: ProviderSignIn,
  desktop: boolean,
  dismiss: (origin: Element) => void
): ReactNode => {
  const waiting = ProviderSignInState.$is("Pending")(signIn.state);
  const feedback = linkFeedback(signIn);

  if (desktop) {
    return (
      <LinkOfferControl
        waiting={waiting}
        feedback={feedback}
        onStart={signIn.choose}
        onCancel={signIn.cancel}
        onDismiss={dismiss}
      />
    );
  }

  return (
    <ApplicationNotice>
      <LinkOffer
        waiting={waiting}
        feedback={feedback}
        onStart={signIn.choose}
        onCancel={signIn.cancel}
        onDismiss={dismiss}
      />
    </ApplicationNotice>
  );
};

const linkContent = ({
  signIn,
  desktop,
  dismiss,
  established,
}: Readonly<{
  signIn: ProviderSignIn;
  desktop: boolean;
  dismiss: (origin: Element) => void;
  established: () => void;
}>): ReactNode => {
  const state = signIn.state;

  if (ProviderSignInState.$is("Disclosed")(state)) {
    return disclosureContent(signIn, state.code, established);
  }

  if (
    ProviderSignInState.$is("Settled")(state) &&
    ProviderResult.$is("AlreadyLinked")(state.result)
  ) {
    return alreadyLinkedContent(signIn);
  }

  return offerContent(signIn, desktop, dismiss);
};

const linkVisible = (signIn: ProviderSignIn, standing: string, dismissed: boolean): boolean => {
  const state = signIn.state;

  if (ProviderSignInState.$is("Disclosed")(state)) return true;

  if (
    ProviderSignInState.$is("Settled")(state) &&
    ProviderResult.$is("AlreadyLinked")(state.result)
  ) {
    return true;
  }

  return standing === "missing" && !dismissed;
};

export const ProviderLinkPrompt = (): JSX.Element => {
  const standing = useAtomValue(providerCredentialStanding);
  const setStanding = useAtomSet(providerCredentialStanding);
  const [dismissed, setDismissed] = useState(readLinkOfferDismissed);
  const desktop = useDesktopViewport();

  const onSettled = useCallback(
    (result: ProviderResult): void => {
      if (ProviderResult.$is("Linked")(result) || ProviderResult.$is("AlreadyLinked")(result)) {
        setStanding("established");
      }
    },
    [setStanding]
  );

  const { mounted, ...signIn } = useProviderSignIn({
    purpose: Option.some(ProviderPurpose.Link()),
    gate: ProviderGate.Open(),
    onSettled,
  });

  const established = useCallback(() => setStanding("established"), [setStanding]);

  const dismiss = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    rememberLinkOfferDismissed();
    setDismissed(true);
  };

  if (!linkVisible(signIn, standing, dismissed)) return <></>;

  return (
    <div className="contents" ref={mounted}>
      {linkContent({ signIn, desktop, dismiss, established })}
    </div>
  );
};

ProviderLinkPrompt.initialValue = (
  standing: "established" | "missing"
): readonly [Atom.Atom<unknown>, unknown] => [providerCredentialStanding, standing];
