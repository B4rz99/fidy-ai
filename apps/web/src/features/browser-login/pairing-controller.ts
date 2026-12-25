import { destinationAfterLogin } from "@/session/login-destination";
import { useAtomSet } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Data, DateTime, Effect, Option, Queue, Redacted } from "effect";
import { Atom } from "effect/reactivity";
import { type RefCallback, type RefObject, useCallback, useRef, useState } from "react";
import { PairingSettlement, awaitNextPoll, settlePairing } from "@/browser/pairing-redemption";
import { useSessionIssuance } from "@/session/current-binding";
import { useSession } from "@/session/session-context";
import type {
  EmailAddress,
  EmailVerificationCode,
  WebAuthClient,
  WebAuthSuccess,
} from "@/transport/client";

export const invalidPairingMessage = "Esta vinculación ya no es válida. Inicia de nuevo." as const;

export type BrowserLoginPairingViewState = Data.TaggedEnum<{
  Idle: {};
  Starting: {};
  AwaitingApproval: Readonly<{
    publicCode: string;
    expiresAt: number;
    emailRetryAt: number;
    emailStep: "ready" | "sending" | "code" | "submitting" | "rejected";
  }>;
  Authenticated: {};
  Invalid: {};
  Uncertain: {};
  Expired: Readonly<{ publicCode: string }>;
}>;

export const BrowserLoginPairingViewState = Data.taggedEnum<BrowserLoginPairingViewState>();

type StartPairingCommand = Readonly<{
  onReady: () => void;
  onAuthenticated: () => void;
  onStateChange: (state: BrowserLoginPairingViewState) => void;
}>;

type LogoutCommand = Readonly<{
  onLoggedOut: () => void;
}>;

type EmailCommand = Readonly<{
  onStateChange: (state: BrowserLoginPairingViewState) => void;
}>;

type StartedPairing = WebAuthSuccess<"browserLogin", "startPairing">;

type ActivePairing = StartedPairing & Readonly<{ codeAccepted: Queue.Queue<void> }>;

const millisecondsPerSecond = 1_000;

const invalidState = BrowserLoginPairingViewState.Invalid();

type VerifiedEmailAddress = EmailAddress;

type VerifiedEmailCombinedCode = EmailVerificationCode;

type PairingSecretClosure = Readonly<{
  active: () => Option.Option<ActivePairing>;
  setActive: (pairing: ActivePairing) => void;
  stageEmail: (email: VerifiedEmailAddress) => void;
  stageCombinedCode: (combinedCode: VerifiedEmailCombinedCode) => void;
  takeEmail: () => Option.Option<VerifiedEmailAddress>;
  stageResend: () => boolean;
  takeCombinedCode: () => Option.Option<VerifiedEmailCombinedCode>;
  clear: () => void;
  generation: () => number;
  emailRetryAt: () => number;
  setEmailRetryAt: (deadline: number) => void;
}>;

const makePairingSecretClosure = (): PairingSecretClosure => {
  let activePairing = Option.none<ActivePairing>();
  let requestedEmail = Option.none<VerifiedEmailAddress>();
  let rememberedEmail = Option.none<VerifiedEmailAddress>();
  let submittedCombinedCode = Option.none<VerifiedEmailCombinedCode>();
  let generation = 0;
  let emailRetryAt = 0;

  return {
    active: () => activePairing,
    setActive: (pairing): void => {
      activePairing = Option.some(pairing);
    },
    stageEmail: (email): void => {
      requestedEmail = Option.some(email);
      rememberedEmail = Option.some(email);
    },
    stageCombinedCode: (combinedCode): void => {
      submittedCombinedCode = Option.some(combinedCode);
    },
    takeEmail: (): Option.Option<EmailAddress> => {
      const value = requestedEmail;
      requestedEmail = Option.none();

      return value;
    },
    stageResend: (): boolean => {
      if (Option.isNone(rememberedEmail)) return false;
      requestedEmail = rememberedEmail;

      return true;
    },
    takeCombinedCode: (): Option.Option<EmailVerificationCode> => {
      const value = submittedCombinedCode;
      submittedCombinedCode = Option.none();

      return value;
    },
    clear: (): void => {
      activePairing = Option.none();
      requestedEmail = Option.none();
      rememberedEmail = Option.none();
      submittedCombinedCode = Option.none();
      emailRetryAt = 0;
      generation += 1;
    },
    generation: () => generation,
    emailRetryAt: () => emailRetryAt,
    setEmailRetryAt: (deadline): void => {
      emailRetryAt = deadline;
    },
  };
};

const makeStartPairingCommand = (
  webAuthClient: WebAuthClient,
  sessionIssued: Effect.Effect<boolean>,
  secrets: PairingSecretClosure
): Atom.AtomResultFn<StartPairingCommand, void, never> =>
  webAuthClient.runtime.fn<StartPairingCommand>()(
    (input) =>
      Effect.gen(function* () {
        secrets.clear();
        const generation = secrets.generation();
        input.onStateChange(BrowserLoginPairingViewState.Starting());
        const client = yield* webAuthClient;
        const codeAccepted = yield* Queue.sliding<void>(1);
        const started = yield* client.browserLogin.startPairing().pipe(Effect.option);

        if (Option.isNone(started)) {
          if (secrets.generation() === generation) input.onStateChange(invalidState);

          return;
        }

        if (secrets.generation() !== generation) return;
        const pairing = started.value;
        secrets.setActive({ ...pairing, codeAccepted });

        input.onStateChange(
          BrowserLoginPairingViewState.AwaitingApproval({
            publicCode: pairing.publicCode,
            expiresAt: DateTime.toEpochMillis(pairing.expiresAt),
            emailRetryAt: secrets.emailRetryAt(),
            emailStep: "ready",
          })
        );
        input.onReady();
        const approved = Queue.take(codeAccepted);
        yield* awaitNextPoll({ approved, intervalSeconds: pairing.pollingIntervalSeconds });
        const settlement = yield* settlePairing({ client, pairing, sessionIssued, approved });

        if (secrets.generation() !== generation) return;

        PairingSettlement.$match(settlement, {
          Authenticated: () => input.onAuthenticated(),
          Invalid: () => input.onStateChange(invalidState),
          Uncertain: () => input.onStateChange(BrowserLoginPairingViewState.Uncertain()),
          Expired: () =>
            input.onStateChange(
              BrowserLoginPairingViewState.Expired({ publicCode: pairing.publicCode })
            ),
        });

        if (secrets.generation() === generation) secrets.clear();
      }),
    { concurrent: false }
  );

const makeRequestEmailCommand = (
  webAuthClient: WebAuthClient,
  secrets: PairingSecretClosure
): Atom.AtomResultFn<EmailCommand, void, never> =>
  webAuthClient.runtime.fn<EmailCommand>()(
    (command) =>
      Effect.gen(function* () {
        const pairing = secrets.active();
        const email = secrets.takeEmail();
        const generation = secrets.generation();

        if (Option.isNone(pairing) || Option.isNone(email)) return;
        command.onStateChange(
          BrowserLoginPairingViewState.AwaitingApproval({
            publicCode: pairing.value.publicCode,
            expiresAt: DateTime.toEpochMillis(pairing.value.expiresAt),
            emailRetryAt: secrets.emailRetryAt(),
            emailStep: "sending",
          })
        );
        const client = yield* webAuthClient;

        const requested = yield* client.browserPairingEmailAuthentication
          .start({
            payload: {
              pairingId: pairing.value.pairingId,
              privateVerifier: Redacted.value(pairing.value.privateVerifier),
              email: email.value,
            },
          })
          .pipe(Effect.option);

        if (secrets.generation() === generation) {
          if (Option.isSome(requested)) {
            secrets.setEmailRetryAt(
              DateTime.toEpochMillis(yield* DateTime.now) +
                requested.value.retryAfterSeconds * millisecondsPerSecond
            );
          }

          command.onStateChange(
            BrowserLoginPairingViewState.AwaitingApproval({
              publicCode: pairing.value.publicCode,
              expiresAt: DateTime.toEpochMillis(pairing.value.expiresAt),
              emailStep: "code",
              emailRetryAt: secrets.emailRetryAt(),
            })
          );
        }
      }),
    { concurrent: false }
  );

const makeCompleteEmailCommand = (
  webAuthClient: WebAuthClient,
  secrets: PairingSecretClosure
): Atom.AtomResultFn<EmailCommand, void, never> =>
  webAuthClient.runtime.fn<EmailCommand>()(
    (command) =>
      Effect.gen(function* () {
        const pairing = secrets.active();
        const combinedCode = secrets.takeCombinedCode();
        const generation = secrets.generation();

        if (Option.isNone(pairing) || Option.isNone(combinedCode)) return;
        command.onStateChange(
          BrowserLoginPairingViewState.AwaitingApproval({
            publicCode: pairing.value.publicCode,
            expiresAt: DateTime.toEpochMillis(pairing.value.expiresAt),
            emailRetryAt: secrets.emailRetryAt(),
            emailStep: "submitting",
          })
        );
        const client = yield* webAuthClient;

        const approved = yield* client.browserPairingEmailAuthentication
          .complete({
            payload: {
              pairingId: pairing.value.pairingId,
              privateVerifier: Redacted.value(pairing.value.privateVerifier),
              combinedCode: combinedCode.value,
            },
          })
          .pipe(
            Effect.tap(() => Queue.offer(pairing.value.codeAccepted, undefined)),
            Effect.option
          );

        if (Option.isSome(approved) || secrets.generation() !== generation) return;
        command.onStateChange(
          BrowserLoginPairingViewState.AwaitingApproval({
            publicCode: pairing.value.publicCode,
            expiresAt: DateTime.toEpochMillis(pairing.value.expiresAt),
            emailRetryAt: secrets.emailRetryAt(),
            emailStep: "rejected",
          })
        );
      }),
    { concurrent: false }
  );

const makeLogoutCommand = (
  webAuthClient: WebAuthClient,
  secrets: PairingSecretClosure
): Atom.AtomResultFn<LogoutCommand, void, never> =>
  webAuthClient.runtime.fn<LogoutCommand>()(
    ({ onLoggedOut }) =>
      Effect.gen(function* () {
        const client = yield* webAuthClient;
        yield* client.browserLogin.logout();
        secrets.clear();
        yield* Effect.sync(onLoggedOut);
      }).pipe(Effect.orDie),
    { concurrent: false }
  );

type BrowserLoginPairingController = Readonly<{
  startPairing: Atom.AtomResultFn<StartPairingCommand, void, never>;
  requestEmail: Atom.AtomResultFn<EmailCommand, void, never>;
  completeEmail: Atom.AtomResultFn<EmailCommand, void, never>;
  clear: () => void;
  stageEmail: (email: VerifiedEmailAddress) => void;
  stageCombinedCode: (combinedCode: VerifiedEmailCombinedCode) => void;
  stageResend: () => boolean;
  logout: Atom.AtomResultFn<LogoutCommand, void, never>;
}>;

const makeBrowserLoginPairingController = (
  webAuthClient: WebAuthClient,
  sessionIssued: Effect.Effect<boolean>
): BrowserLoginPairingController => {
  const secrets = makePairingSecretClosure();

  return {
    startPairing: makeStartPairingCommand(webAuthClient, sessionIssued, secrets),
    requestEmail: makeRequestEmailCommand(webAuthClient, secrets),
    completeEmail: makeCompleteEmailCommand(webAuthClient, secrets),
    clear: secrets.clear,
    stageEmail: secrets.stageEmail,
    stageCombinedCode: secrets.stageCombinedCode,
    stageResend: secrets.stageResend,
    logout: makeLogoutCommand(webAuthClient, secrets),
  } as const;
};

export type BrowserLoginPairing = Readonly<{
  mounted: RefCallback<HTMLElement>;
  state: BrowserLoginPairingViewState;
  start: () => void;
  restart: () => void;
  cancel: () => void;
  requestEmail: (email: VerifiedEmailAddress) => void;
  resendEmail: () => void;
  completeEmail: (combinedCode: VerifiedEmailCombinedCode) => void;
  logout: () => void;
}>;

type PairingExecution = Readonly<{
  startPairing: (input: StartPairingCommand) => void;
  runRequestEmail: (input: EmailCommand) => void;
  runCompleteEmail: (input: EmailCommand) => void;
  runLogout: (input: LogoutCommand) => void;
  clear: () => void;
  mounted: RefCallback<HTMLElement>;
}>;

const usePairingExecution = (controller: BrowserLoginPairingController): PairingExecution => {
  const startPairing = useAtomSet(controller.startPairing);
  const runRequestEmail = useAtomSet(controller.requestEmail);
  const runCompleteEmail = useAtomSet(controller.completeEmail);
  const runLogout = useAtomSet(controller.logout);

  const clear = useCallback(() => {
    controller.clear();
    startPairing(Atom.Interrupt);
    runRequestEmail(Atom.Interrupt);
    runCompleteEmail(Atom.Interrupt);
    runLogout(Atom.Interrupt);
  }, [controller, startPairing, runRequestEmail, runCompleteEmail, runLogout]);

  const mounted = useCallback(
    (node: Parameters<RefCallback<HTMLElement>>[0]) => (node !== null ? clear : undefined),
    [clear]
  );

  return { startPairing, runRequestEmail, runCompleteEmail, runLogout, clear, mounted };
};

type PairingEmailActions = Pick<
  BrowserLoginPairing,
  "requestEmail" | "resendEmail" | "completeEmail"
>;

type WaitingPairing = Data.TaggedEnum.Value<BrowserLoginPairingViewState, "AwaitingApproval">;

const canRequestEmail = (state: BrowserLoginPairingViewState): state is WaitingPairing =>
  BrowserLoginPairingViewState.$is("AwaitingApproval")(state) &&
  state.emailStep === "ready" &&
  state.expiresAt > DateTime.toEpochMillis(DateTime.nowUnsafe());

const canSubmitEmailCode = (state: BrowserLoginPairingViewState): state is WaitingPairing =>
  BrowserLoginPairingViewState.$is("AwaitingApproval")(state) &&
  (state.emailStep === "code" || state.emailStep === "rejected") &&
  state.expiresAt > DateTime.toEpochMillis(DateTime.nowUnsafe());

const makePairingEmailActions = ({
  controller,
  latestState,
  emailBusy,
  begin,
  runRequestEmail,
  runCompleteEmail,
  changeState,
}: Readonly<{
  controller: BrowserLoginPairingController;
  latestState: RefObject<BrowserLoginPairingViewState>;
  emailBusy: RefObject<boolean>;
  begin: (onReady: () => void) => void;
  runRequestEmail: PairingExecution["runRequestEmail"];
  runCompleteEmail: PairingExecution["runCompleteEmail"];
  changeState: EmailCommand["onStateChange"];
}>): PairingEmailActions => {
  const requestEmail = (email: VerifiedEmailAddress): void => {
    if (emailBusy.current) return;

    const send = (): void => {
      if (!canRequestEmail(latestState.current)) return;
      emailBusy.current = true;
      controller.stageEmail(email);
      runRequestEmail({ onStateChange: changeState });
    };

    if (BrowserLoginPairingViewState.$is("Idle")(latestState.current)) begin(send);
    else send();
  };

  const resendEmail = (): void => {
    if (
      emailBusy.current ||
      !canSubmitEmailCode(latestState.current) ||
      latestState.current.emailRetryAt > DateTime.toEpochMillis(DateTime.nowUnsafe())
    ) {
      return;
    }

    if (controller.stageResend()) {
      emailBusy.current = true;
      runRequestEmail({ onStateChange: changeState });
    }
  };

  const completeEmail = (combinedCode: VerifiedEmailCombinedCode): void => {
    if (emailBusy.current || !canSubmitEmailCode(latestState.current)) return;
    emailBusy.current = true;
    controller.stageCombinedCode(combinedCode);
    runCompleteEmail({ onStateChange: changeState });
  };

  return { requestEmail, resendEmail, completeEmail };
};

type PairingPresentation = Readonly<{
  latestState: RefObject<BrowserLoginPairingViewState>;
  admitStart: () => boolean;
  emailBusy: RefObject<boolean>;
  pairingState: BrowserLoginPairingViewState;
  changeState: EmailCommand["onStateChange"];
}>;

const isRetiredPairing = (state: BrowserLoginPairingViewState): boolean =>
  BrowserLoginPairingViewState.$is("Invalid")(state) ||
  BrowserLoginPairingViewState.$is("Expired")(state) ||
  BrowserLoginPairingViewState.$is("Uncertain")(state);

const idlePairingState = BrowserLoginPairingViewState.Idle();

const usePairingPresentation = (retire: () => void): PairingPresentation => {
  const latestState = useRef<BrowserLoginPairingViewState>(idlePairingState);
  const startBusy = useRef(false);
  const emailBusy = useRef(false);

  const [pairingState, setPairingState] = useState<BrowserLoginPairingViewState>(idlePairingState);

  const changeState = (next: BrowserLoginPairingViewState): void => {
    if (isRetiredPairing(next)) retire();

    if (!BrowserLoginPairingViewState.$is("Starting")(next)) startBusy.current = false;

    if (
      !BrowserLoginPairingViewState.$is("AwaitingApproval")(next) ||
      (next.emailStep !== "sending" && next.emailStep !== "submitting")
    ) {
      emailBusy.current = false;
    }

    latestState.current = next;
    setPairingState(next);
  };

  const admitStart = (): boolean => {
    if (startBusy.current || !BrowserLoginPairingViewState.$is("Idle")(latestState.current)) {
      return false;
    }

    startBusy.current = true;

    return true;
  };

  return { latestState, admitStart, emailBusy, pairingState, changeState };
};

const usePairingController = (): BrowserLoginPairingController => {
  const { webAuthClient } = useRouter().options.context;
  const { sessionIssued } = useSessionIssuance();

  const [controller] = useState(() =>
    makeBrowserLoginPairingController(webAuthClient, sessionIssued)
  );

  return controller;
};

export const useBrowserLoginPairing = (): BrowserLoginPairing => {
  const router = useRouter();

  const { authentication, completeLogin, completeLogout, replaceAuthenticationLifetime } =
    useSession();

  const controller = usePairingController();

  const { startPairing, runRequestEmail, runCompleteEmail, runLogout, clear, mounted } =
    usePairingExecution(controller);

  const { latestState, admitStart, emailBusy, pairingState, changeState } =
    usePairingPresentation(clear);

  const state: BrowserLoginPairingViewState =
    authentication === "signed-in" ? BrowserLoginPairingViewState.Authenticated() : pairingState;

  const begin = (onReady: () => void): void => {
    if (!admitStart()) return;
    startPairing({
      onReady,
      onAuthenticated: () => {
        completeLogin();
        window.location.assign(destinationAfterLogin(router.state.location.search));
      },
      onStateChange: changeState,
    });
  };

  const start = (): void => begin(() => undefined);

  const logout = (): void => {
    runLogout({ onLoggedOut: completeLogout });
  };

  const restart = (): void => {
    if (!isRetiredPairing(latestState.current)) return;
    clear();
    changeState(BrowserLoginPairingViewState.Idle());
    replaceAuthenticationLifetime();
  };

  const emailActions = makePairingEmailActions({
    controller,
    latestState,
    emailBusy,
    begin,
    runRequestEmail,
    runCompleteEmail,
    changeState,
  });

  return {
    mounted,
    state,
    start,
    restart,
    cancel: (): void => {
      clear();
      changeState(BrowserLoginPairingViewState.Idle());
    },
    ...emailActions,
    logout,
  };
};
