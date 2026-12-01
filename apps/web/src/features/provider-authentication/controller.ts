import { browserRuntime } from "@/transport/browser-runtime";
import { destinationAfterLogin } from "@/session/login-destination";
import { useAtomSet } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Cause, Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { type RefCallback, useCallback, useState } from "react";
import { useSession } from "@/session/session-context";
import {
  type AuthenticationProvider,
  type WebAuthClient,
  type WebAuthSuccess,
} from "@/transport/client";

type Client = WebAuthClient["Service"];

type Pairing = WebAuthSuccess<"browserLogin", "startPairing">;

type CommandError =
  | Effect.Error<ReturnType<Client["browserLogin"]["startPairing"]>>
  | Effect.Error<ReturnType<Client["providerAuthentication"]["start"]>>
  | "rejected"
  | "cancelled";

export type ProviderViewState =
  | Readonly<{ status: "editing" }>
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "recovery"; code: string }>
  | Readonly<{ status: "uncertain" }>
  | Readonly<{ status: "popupBlocked" }>
  | Readonly<{ status: "refused" }>
  | Readonly<{ status: "cancelled" }>;

type Submission = Readonly<{
  provider: AuthenticationProvider;
  intent: "signup" | "login";
  revision: string;
  popup: Window;
}>;

type RetryInput = Pick<Submission, "provider" | "intent" | "revision">;

const providerClient = (
  client: Client,
  provider: AuthenticationProvider
): Pick<Client["providerAuthentication"], "start" | "status" | "complete"> => {
  const api = client.providerAuthentication;

  return provider === "google"
    ? api
    : { start: api.startMicrosoft, status: api.statusMicrosoft, complete: api.completeMicrosoft };
};

type ProviderPoll = (
  client: Client,
  input: Readonly<{
    provider: AuthenticationProvider;
    pairing: Pairing;
    beforeRequest: Option.Option<() => void>;
  }>
) => Effect.Effect<
  WebAuthSuccess<"providerAuthentication", "status">,
  Effect.Error<ReturnType<Client["providerAuthentication"]["status"]>>
>;

const makeProviderPoller = (): ProviderPoll => {
  const intervalMilliseconds = 1_000;
  let readyAt = 0;

  return (client, { provider, pairing, beforeRequest }): ReturnType<ProviderPoll> =>
    Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      if (readyAt > current) yield* Effect.sleep(readyAt - current);
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;

      if (Option.isSome(beforeRequest)) beforeRequest.value();
      const result = yield* providerClient(client, provider).status({ payload: proof(pairing) });
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;

      return result;
    });
};

const withinPairingLifetime = <Value, Error>(
  pairing: Pairing,
  work: Effect.Effect<Value, Error>
): Effect.Effect<Value, Error | "rejected"> =>
  Effect.gen(function* () {
    const remaining = DateTime.toEpochMillis(pairing.expiresAt) - (yield* Clock.currentTimeMillis);

    if (remaining <= 0) return yield* Effect.fail("rejected" as const);

    return yield* work.pipe(
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail("rejected" as const) })
    );
  });

type ProviderVerificationInput = Pick<ControllerInput, "setState"> &
  Readonly<{
    popup: Window;
    provider: AuthenticationProvider;
    poll: ProviderPoll;
  }>;

const pollProviderVerification = (
  client: Client,
  pairing: Pairing,
  input: ProviderVerificationInput
): Effect.Effect<void, Effect.Error<ReturnType<ProviderPoll>> | "rejected" | "cancelled"> =>
  Effect.gen(function* () {
    let popupClosed = input.popup.closed;

    const observePopup = (): void => {
      popupClosed = input.popup.closed;
    };

    const result = yield* input
      .poll(client, {
        provider: input.provider,
        pairing,
        beforeRequest: Option.some(observePopup),
      })
      .pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          () => Effect.fail(input.popup.closed ? ("cancelled" as const) : ("rejected" as const))
        )
      );

    if (result.status === "verified") return;

    if (result.status === "rejected") return yield* Effect.fail("rejected" as const);

    if (result.status === "pending" && popupClosed) return yield* Effect.fail("cancelled" as const);

    return yield* pollProviderVerification(client, pairing, input);
  });

const awaitProviderVerification = (
  client: Client,
  pairing: Pairing,
  input: ProviderVerificationInput
): Effect.Effect<void, "rejected" | "cancelled"> =>
  withinPairingLifetime(pairing, pollProviderVerification(client, pairing, input)).pipe(
    Effect.mapError((error) => (error === "cancelled" ? error : ("rejected" as const)))
  );

type PairingProof = Readonly<{
  pairingId: Pairing["pairingId"];
  privateVerifier: Redacted.Redacted.Value<Pairing["privateVerifier"]>;
}>;

const proof = (pairing: Pairing): PairingProof => ({
  pairingId: pairing.pairingId,
  privateVerifier: Redacted.value(pairing.privateVerifier),
});

const redeem = (
  input: Readonly<{
    client: Client;
    pairing: Pairing;
    authenticated: () => void;
    isCurrent: () => boolean;
  }>
): Effect.Effect<void, "rejected"> =>
  input.client.browserLogin.redeemPairing({ payload: proof(input.pairing) }).pipe(
    Effect.mapError(() => "rejected" as const),
    Effect.flatMap((result) =>
      result.status === "authenticated"
        ? Effect.sync(() => {
            if (input.isCurrent()) input.authenticated();
          })
        : Effect.fail("rejected" as const)
    )
  );

type AttemptCommand = Readonly<{ generation: number }>;

type AttemptBinding = Readonly<{ generation: number; phase: ActiveAttempt["phase"] }>;

type ProviderController = Readonly<{
  start: Atom.AtomResultFn<AttemptCommand, void>;
  acknowledge: Atom.AtomResultFn<AttemptCommand, void>;
  clear: () => void;
  cancellation: () => ProviderViewState;
  stage: (submission: Submission, binding: AttemptBinding) => boolean;
  binding: () => AttemptBinding;
  matches: (binding: AttemptBinding) => boolean;
  reserveStart: (binding: AttemptBinding) => Option.Option<AttemptBinding>;
  reserveAcknowledgement: (binding: AttemptBinding) => boolean;
  attach: () => void;
  show: ControllerInput["setState"];
}>;

type ControllerInput = Readonly<{
  webAuthClient: WebAuthClient;
  setState: (state: ProviderViewState) => void;
  authenticated: () => void;
}>;

type ActiveAttempt = {
  phase: ProviderViewState["status"] | "starting" | "disposed";
  submission: Option.Option<Submission>;
  pairing: Option.Option<Pairing>;
  popup: Option.Option<Window>;
  generation: number;
  completionRequested: boolean;
  provider: AuthenticationProvider;
  poll: ProviderPoll;
};

const canRetryProvider = (phase: ActiveAttempt["phase"]): boolean =>
  phase === "popupBlocked" || phase === "refused" || phase === "cancelled";

const isDOMException = Schema.is(Schema.instanceOf(DOMException));

const closeProviderPopup = (popup: Window): void => {
  if (popup.closed) return;
  let location: string;

  try {
    location = popup.location.href;
  } catch (cause) {
    if (isDOMException(cause) && cause.name === "SecurityError") return;
    throw cause;
  }

  if (location === "about:blank" || new URL(location).origin === window.location.origin) {
    popup.close();
  }
};

const clearAttempt = (active: ActiveAttempt): void => {
  active.generation += 1;
  active.phase = "disposed";
  active.submission = Option.none();
  active.pairing = Option.none();
  Option.map(active.popup, closeProviderPopup);
  active.popup = Option.none();
};

const navigateProviderPopup = (
  popup: Window,
  authorizationUrl: string
): Effect.Effect<void, "cancelled"> =>
  popup.closed
    ? Effect.fail("cancelled" as const)
    : Effect.sync(() => popup.location.replace(authorizationUrl));

const failureState = (
  active: ActiveAttempt,
  cause: Cause.Cause<CommandError>
): ProviderViewState => {
  if (active.completionRequested) return { status: "uncertain" };

  const cancelled = Cause.findErrorOption(cause).pipe(
    Option.exists((error) => error === "cancelled")
  );

  return { status: cancelled ? "cancelled" : "refused" };
};

const requireCurrentAttempt = (active: ActiveAttempt, generation: number): Effect.Effect<void> =>
  active.generation === generation ? Effect.void : Effect.interrupt;

const executeStart = (
  input: ControllerInput,
  active: ActiveAttempt
): Effect.Effect<void, CommandError> =>
  Effect.gen(function* () {
    const staged = active.submission;
    active.submission = Option.none();

    if (Option.isNone(staged)) {
      return;
    }

    const current = active.generation;
    input.setState({ status: "waiting" });
    const client = yield* input.webAuthClient;
    yield* requireCurrentAttempt(active, current);

    const started = yield* client.browserLogin.startPairing();

    yield* requireCurrentAttempt(active, current);
    active.pairing = Option.some(started);

    const authorization = yield* providerClient(client, staged.value.provider).start({
      payload:
        staged.value.intent === "signup"
          ? { ...proof(started), intent: "signup", consentRevision: staged.value.revision }
          : { ...proof(started), intent: "login" },
    });

    yield* requireCurrentAttempt(active, current);
    yield* navigateProviderPopup(staged.value.popup, authorization.authorizationUrl);

    yield* awaitProviderVerification(client, started, {
      ...input,
      setState: (state) => {
        if (active.generation === current) input.setState(state);
      },
      provider: staged.value.provider,
      popup: staged.value.popup,
      poll: active.poll,
    });

    yield* requireCurrentAttempt(active, current);
    closeProviderPopup(staged.value.popup);
    yield* executeCompletion(input, active);
  });

const claimCompletion = (active: ActiveAttempt): boolean => {
  if (active.completionRequested) return false;
  active.completionRequested = true;

  return true;
};

const executeCompletion = (
  input: ControllerInput,
  active: ActiveAttempt
): Effect.Effect<void, CommandError> =>
  Effect.gen(function* () {
    const pairing = active.pairing;

    if (Option.isNone(pairing) || active.completionRequested) return;
    const current = active.generation;
    input.setState({ status: "waiting" });
    const client = yield* input.webAuthClient;

    if (active.generation !== current) return;

    if (!claimCompletion(active)) return;
    const provider = active.provider;

    const result = yield* providerClient(client, provider).complete({
      payload: proof(pairing.value),
    });

    if (active.generation !== current) return;

    if (result.status === "created") {
      input.setState({ status: "recovery", code: Redacted.value(result.backupRecoveryCode) });
    } else {
      yield* redeem({
        client,
        pairing: pairing.value,
        authenticated: input.authenticated,
        isCurrent: () => active.generation === current,
      });

      if (active.generation === current) clearAttempt(active);
    }
  });

const executeAcknowledgement = (
  input: ControllerInput,
  active: ActiveAttempt
): Effect.Effect<void, CommandError> =>
  Effect.gen(function* () {
    const pairing = active.pairing;

    if (Option.isNone(pairing)) {
      return;
    }

    const current = active.generation;
    const client = yield* input.webAuthClient;

    if (active.generation !== current) return;
    input.setState({ status: "waiting" });
    yield* redeem({
      client,
      pairing: pairing.value,
      authenticated: input.authenticated,
      isCurrent: () => active.generation === current,
    });

    if (active.generation === current) clearAttempt(active);
  });

const guardedCommand = <Value extends AttemptCommand>(
  input: ControllerInput,
  active: ActiveAttempt,
  command: (value: Value) => Effect.Effect<void, CommandError>
): Atom.AtomResultFn<Value, void> =>
  input.webAuthClient.runtime.fn<Value>()(
    (value) => {
      const current = value.generation;

      if (active.generation !== current) return Effect.void;

      return command(value).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) || active.generation !== current
            ? Effect.void
            : Effect.sync(() => {
                const state = failureState(active, cause);
                clearAttempt(active);
                input.setState(state);
              })
        )
      );
    },
    { concurrent: false }
  );

const refuseExpiredAttempt = (input: ControllerInput, active: ActiveAttempt): boolean => {
  if (
    Option.isNone(active.pairing) ||
    DateTime.toEpochMillis(active.pairing.value.expiresAt) >
      browserRuntime.runSync(Clock.currentTimeMillis)
  ) {
    return false;
  }

  const state: ProviderViewState = {
    status: active.completionRequested ? "uncertain" : "refused",
  };

  clearAttempt(active);
  input.setState(state);

  return true;
};

const providerAdmission = (
  input: ControllerInput,
  active: ActiveAttempt
): Pick<
  ProviderController,
  "binding" | "matches" | "show" | "reserveAcknowledgement" | "reserveStart"
> => {
  const matches = (binding: AttemptBinding): boolean =>
    active.generation === binding.generation && active.phase === binding.phase;

  return {
    binding: () => ({ generation: active.generation, phase: active.phase }),
    matches,
    show: input.setState,
    reserveAcknowledgement: (binding) => {
      if (!matches(binding) || active.phase !== "recovery" || refuseExpiredAttempt(input, active)) {
        return false;
      }

      input.setState({ status: "waiting" });

      return true;
    },
    reserveStart: (binding) => {
      if (!matches(binding) || refuseExpiredAttempt(input, active)) return Option.none();

      if (active.phase !== "editing" && !canRetryProvider(active.phase)) {
        return Option.none();
      }

      clearAttempt(active);
      active.completionRequested = false;
      active.phase = "starting";

      return Option.some({ generation: active.generation, phase: active.phase });
    },
  };
};

const makeProviderController = (originalInput: ControllerInput): ProviderController => {
  const active: ActiveAttempt = {
    phase: "editing",
    submission: Option.none(),
    pairing: Option.none(),
    popup: Option.none(),
    generation: 0,
    completionRequested: false,
    provider: "google",
    poll: makeProviderPoller(),
  };

  const input: ControllerInput = {
    ...originalInput,
    setState: (state) => {
      active.phase = state.status;
      originalInput.setState(state);
    },
  };

  const admission = providerAdmission(input, active);

  return {
    ...admission,
    attach: () => {
      if (active.phase === "disposed") input.setState({ status: "editing" });
    },
    start: guardedCommand(input, active, () => executeStart(input, active)),
    acknowledge: guardedCommand(input, active, () => executeAcknowledgement(input, active)),
    clear: () => clearAttempt(active),
    cancellation: () => ({ status: active.completionRequested ? "uncertain" : "cancelled" }),
    stage: (value, binding) => {
      if (!admission.matches(binding) || active.phase !== "starting") return false;
      active.submission = Option.some(value);
      active.provider = value.provider;
      active.popup = Option.some(value.popup);

      return true;
    },
  };
};

type ProviderAuthentication = Readonly<{
  state: ProviderViewState;
  provider: AuthenticationProvider;
  mounted: RefCallback<HTMLElement>;
  start: (provider: AuthenticationProvider, intent: "signup" | "login", revision: string) => void;
  retry: () => void;
  restart: () => void;
  cancel: () => void;
  acknowledge: () => void;
}>;

const startProvider = ({
  controller,
  runStart,
  binding,
  provider,
  intent,
  revision,
}: Readonly<{
  controller: ProviderController;
  runStart: (value: AttemptCommand) => void;
  binding: AttemptBinding;
}> &
  Pick<Submission, "provider" | "intent" | "revision">): boolean => {
  const reservation = controller.reserveStart(binding);

  if (Option.isNone(reservation)) return false;
  const popup = window.open("about:blank", "_blank", "popup,width=500,height=700");

  if (popup === null) {
    if (!controller.matches(reservation.value)) return false;
    controller.show({ status: "popupBlocked" });

    return true;
  }

  popup.opener = null;

  if (!controller.stage({ provider, intent, revision, popup }, reservation.value)) {
    closeProviderPopup(popup);

    return false;
  }

  runStart({ generation: reservation.value.generation });

  return true;
};

type ProviderCommands = Readonly<{
  runStart: (value: AttemptCommand | typeof Atom.Interrupt) => void;
  runAcknowledgement: (value: AttemptCommand | typeof Atom.Interrupt) => void;
  clear: () => void;
  mounted: RefCallback<HTMLElement>;
}>;

const useProviderCommands = (controller: ProviderController): ProviderCommands => {
  const runStart = useAtomSet(controller.start);
  const runAcknowledgement = useAtomSet(controller.acknowledge);

  const clear = useCallback((): void => {
    controller.clear();
    runStart(Atom.Interrupt);
    runAcknowledgement(Atom.Interrupt);
  }, [controller, runStart, runAcknowledgement]);

  const mounted = useCallback(
    (node: Parameters<RefCallback<HTMLElement>>[0]) => {
      if (node === null) return;
      controller.attach();

      return (): void => clear();
    },
    [clear, controller]
  );

  return { runStart, runAcknowledgement, clear, mounted };
};

const providerActions = ({
  controller,
  state,
  retryInput,
  setRetryInput,
  runStart,
  runAcknowledgement,
  clear,
  mounted,
}: Readonly<{
  controller: ProviderController;
  state: ProviderViewState;
  retryInput: Option.Option<RetryInput>;
  setRetryInput: (input: Option.Option<RetryInput>) => void;
}> &
  ProviderCommands): ProviderAuthentication => {
  const binding = controller.binding();

  const start: ProviderAuthentication["start"] = (provider, intent, revision) => {
    if (startProvider({ controller, runStart, binding, provider, intent, revision })) {
      setRetryInput(Option.some({ provider, intent, revision }));
    }
  };

  return {
    state,
    provider: Option.match(retryInput, {
      onNone: () => "google",
      onSome: (input) => input.provider,
    }),
    mounted,
    start,
    retry: (): void => {
      if (!canRetryProvider(state.status)) return;
      Option.map(retryInput, ({ provider, intent, revision }) => start(provider, intent, revision));
    },
    cancel: (): void => {
      if (!controller.matches(binding)) return;
      const cancellation = controller.cancellation();
      clear();
      controller.show(cancellation);
    },
    restart: (): void => {
      if (!controller.matches(binding)) return;
      clear();
      setRetryInput(Option.none());
      controller.show({ status: "editing" });
    },
    acknowledge: (): void => {
      if (controller.reserveAcknowledgement(binding)) {
        runAcknowledgement({ generation: binding.generation });
      }
    },
  };
};

export const useProviderAuthentication = (): ProviderAuthentication => {
  const router = useRouter();
  const session = useSession();
  const [state, setState] = useState<ProviderViewState>({ status: "editing" });
  const [retryInput, setRetryInput] = useState<Option.Option<RetryInput>>(() => Option.none());

  const [controller] = useState(() =>
    makeProviderController({
      webAuthClient: router.options.context.webAuthClient,
      setState,
      authenticated: () => {
        session.completeLogin();
        window.location.assign(destinationAfterLogin(router.state.location.search));
      },
    })
  );

  const { runStart, runAcknowledgement, clear, mounted } = useProviderCommands(controller);

  return providerActions({
    controller,
    state,
    retryInput,
    setRetryInput,
    runStart,
    runAcknowledgement,
    clear,
    mounted,
  });
};

export const closeProviderReturn = (node: Parameters<RefCallback<HTMLElement>>[0]): void => {
  if (node === null) return;
  window.close();
};
