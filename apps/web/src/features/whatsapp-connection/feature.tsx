import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Effect, Option } from "effect";
import type { Atom } from "effect/reactivity";
import { type JSX, useState } from "react";
import type { WebAuthClient } from "@/transport/client";
import { ApplicationNotice } from "@/ui/components/application";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";
import {
  type Issued,
  type Refusal,
  type Standing,
  decideConnection,
  startConnection,
} from "./connection";
import { whatsappStanding } from "./state";
import { ConnectConfirmation, ConnectOffer, ConnectWaiting, Connected } from "./view";

type ConnectionView =
  | Readonly<{ step: "offer"; refusal: Option.Option<Refusal>; issuing: boolean }>
  | Readonly<{ step: "waiting"; issued: Issued }>
  | Readonly<{ step: "confirming"; phoneSuffix: Option.Option<string>; deciding: boolean }>
  | Readonly<{ step: "connected" }>;

type StartCommand = Readonly<{
  onIssued: (issued: Issued) => void;
  onSettled: (standing: Standing) => void;
}>;

type DecideCommand = Readonly<{
  decision: "confirm" | "reject";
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

const initialView = offer(Option.none());

const viewOf = (standing: Standing): ConnectionView => {
  if (standing.status === "connected") return { step: "connected" };

  if (standing.status === "confirming") {
    return { step: "confirming", phoneSuffix: standing.phoneSuffix, deciding: false };
  }

  return offer(Option.some(standing.refusal));
};

type Commands = Readonly<{
  start: (input: StartCommand) => void;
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
    return <ConnectWaiting link={view.issued.link} message={view.issued.message} />;
  }

  if (view.step === "confirming") {
    const choose = (decision: "confirm" | "reject"): void => {
      if (view.deciding) return;
      setView({ ...view, deciding: true });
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
      onIssued: (issued) => setView({ step: "waiting", issued }),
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
  const [view, setView] = useState<ConnectionView>(initialView);
  const commands = useCommands(router.options.context.webAuthClient);

  if (view.step === "connected") {
    const acknowledged = (origin: Element): void => {
      focusWorkspaceHeading(origin);
      setView(initialView);
    };

    return (
      <ApplicationNotice>
        <Connected onAcknowledged={acknowledged} />
      </ApplicationNotice>
    );
  }

  if (standing !== "missing" || dismissed) return <></>;

  const settle = (settled: Standing): void => {
    if (settled.status === "connected") setStanding("connected");
    setView(viewOf(settled));
  };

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

WhatsAppConnectionPrompt.initialValue = (
  standing: "connected" | "missing"
): readonly [Atom.Atom<unknown>, unknown] => [whatsappStanding, standing];
