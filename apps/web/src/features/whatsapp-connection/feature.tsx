import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Effect, Option } from "effect";
import { Atom } from "effect/reactivity";
import { type JSX, type ReactNode, useState } from "react";
import type { WebAuthClient } from "@/transport/client";
import { ApplicationNotice } from "@/ui/components/application";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";
import {
  type Decision,
  type Issued,
  type Refusal,
  type Standing,
  decideConnection,
  startConnection,
} from "./connection";
import { type WhatsAppStanding, whatsappStanding } from "./state";
import { ConnectConfirmation, ConnectOffer, ConnectWaiting, Connected } from "./view";

type Answer = Exclude<Decision, "withdraw">;

type ConnectionView =
  | Readonly<{ step: "offer"; refusal: Option.Option<Refusal>; issuing: boolean }>
  | Readonly<{ step: "waiting"; issued: Issued; withdrawing: boolean }>
  | Readonly<{ step: "confirming"; phoneSuffix: string; deciding: Option.Option<Answer> }>
  | Readonly<{ step: "connected" }>;

type StartCommand = Readonly<{
  onIssued: (issued: Issued) => void;
  onSettled: (standing: Standing) => void;
}>;

type DecideCommand = Readonly<{
  decision: Decision;
  onSettled: (standing: Standing) => void;
}>;

const createStartCommand = (
  webAuthClient: WebAuthClient
): Atom.AtomResultFn<StartCommand, void, never> =>
  webAuthClient.runtime.fn<StartCommand>()((input) =>
    startConnection(webAuthClient, input).pipe(
      Effect.flatMap((standing) => Effect.sync(() => input.onSettled(standing)))
    )
  );

const createDecideCommand = (
  webAuthClient: WebAuthClient
): Atom.AtomResultFn<DecideCommand, void, never> =>
  webAuthClient.runtime.fn<DecideCommand>()((input) =>
    decideConnection(webAuthClient, input.decision).pipe(
      Effect.flatMap((standing) => Effect.sync(() => input.onSettled(standing)))
    )
  );

const offer = (refusal: Option.Option<Refusal>): ConnectionView => ({
  step: "offer",
  refusal,
  issuing: false,
});

const viewFor = (
  standing: WhatsAppStanding | Standing,
  refusal: Option.Option<Refusal>
): ConnectionView => {
  if (standing.status === "connected") return { step: "connected" };

  if (standing.status === "confirming") {
    return { step: "confirming", phoneSuffix: standing.phoneSuffix, deciding: Option.none() };
  }

  return offer(refusal);
};

const restoredView = (standing: WhatsAppStanding): ConnectionView =>
  viewFor(standing, Option.none());

const viewOf = (standing: Standing): ConnectionView =>
  standing.status === "refused"
    ? viewFor(standing, Option.some(standing.refusal))
    : viewFor(standing, Option.none());

type Commands = Readonly<{
  start: (input: StartCommand | typeof Atom.Interrupt) => void;
  decide: (input: DecideCommand) => void;
}>;

const useCommands = (webAuthClient: WebAuthClient): Commands => {
  const [start] = useState(() => createStartCommand(webAuthClient));
  const [decide] = useState(() => createDecideCommand(webAuthClient));

  return { start: useAtomSet(start), decide: useAtomSet(decide) };
};

type StepProps = Readonly<{
  view: Exclude<ConnectionView, Readonly<{ step: "connected" }>>;
  setView: (view: ConnectionView) => void;
  settle: (standing: Standing) => void;
  commands: Commands;
  onDismiss: (origin: Element) => void;
}>;

const PendingStep = ({ view, setView, settle, commands, onDismiss }: StepProps): JSX.Element => {
  if (view.step === "waiting") {
    const withdraw = (): void => {
      if (view.withdrawing) return;
      commands.start(Atom.Interrupt);
      setView({ ...view, withdrawing: true });
      commands.decide({ decision: "withdraw", onSettled: settle });
    };

    return (
      <ConnectWaiting
        link={view.issued.link}
        message={view.issued.message}
        withdrawing={view.withdrawing}
        onWithdraw={withdraw}
      />
    );
  }

  if (view.step === "confirming") {
    const choose = (decision: Answer): void => {
      if (Option.isSome(view.deciding)) return;
      setView({ ...view, deciding: Option.some(decision) });
      commands.decide({ decision, onSettled: settle });
    };

    return (
      <ConnectConfirmation
        phoneSuffix={view.phoneSuffix}
        deciding={view.deciding}
        onDecide={choose}
      />
    );
  }

  const begin = (): void => {
    if (view.issuing) return;
    setView({ ...view, issuing: true });
    commands.start({
      onIssued: (issued) => setView({ step: "waiting", issued, withdrawing: false }),
      onSettled: settle,
    });
  };

  return (
    <ConnectOffer
      refusal={view.refusal}
      issuing={view.issuing}
      onStart={begin}
      onDismiss={onDismiss}
    />
  );
};

export const WhatsAppConnectionPrompt = (): JSX.Element => {
  const router = useRouter();
  const standing = useAtomValue(whatsappStanding);
  const setStanding = useAtomSet(whatsappStanding);
  const [dismissed, setDismissed] = useState(false);
  const [view, setView] = useState<ConnectionView>(() => restoredView(standing));
  const commands = useCommands(router.options.context.webAuthClient);

  if (view.step === "connected") {
    const acknowledged = (origin: Element): void => {
      focusWorkspaceHeading(origin);
      setStanding({ status: "connected" });
      setView(offer(Option.none()));
    };

    return (
      <ApplicationNotice>
        <Connected onAcknowledged={acknowledged} />
      </ApplicationNotice>
    );
  }

  if (standing.status === "connected" || standing.status === "unobserved" || dismissed) {
    return <></>;
  }

  const settle = (settled: Standing): void => setView(viewOf(settled));

  const dismiss = (origin: Element): void => {
    focusWorkspaceHeading(origin);
    setDismissed(true);
  };

  return (
    <ApplicationNotice>
      <PendingStep
        view={view}
        setView={setView}
        settle={settle}
        commands={commands}
        onDismiss={dismiss}
      />
    </ApplicationNotice>
  );
};

export const WhatsAppFirstPrompt = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element =>
  useAtomValue(whatsappStanding).status === "connected" ? (
    <>{children}</>
  ) : (
    <WhatsAppConnectionPrompt />
  );

WhatsAppConnectionPrompt.initialValue = (
  standing: WhatsAppStanding
): readonly [Atom.Atom<unknown>, unknown] => [whatsappStanding, standing];
