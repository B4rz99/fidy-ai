import { authenticationEndedEvent } from "@/session/authentication-channel";
import { Cause, Clock, Data, DateTime, Effect, Option, type Redacted, Schema } from "effect";
import { HttpClientError } from "effect/http";
import type { Atom } from "effect/reactivity";
import {
  type AuthenticationProvider,
  type BackupRecoveryCode,
  OAuthConsentWithdrawn,
  OAuthInvalid,
  type OAuthReviewChoice,
  ProviderLinkConflict,
  ProviderLinkStale,
  type StartProviderAuthentication,
  type WebAuthClient,
  type WebAuthSuccess,
} from "@/transport/client";
import {
  type ProviderEndpoints,
  type ProviderPairing,
  type ProviderPopup,
  awaitProviderVerification,
  closeProviderPopup,
  createProviderPoll,
  pairingProof,
  providerEndpoints,
} from "./popup";

export type ProviderPurpose = Data.TaggedEnum<{
  Account: Readonly<{ intent: "login" | "signup" }>;
  Link: {};
  Approval: Readonly<{ choice: OAuthReviewChoice }>;
}>;

export const ProviderPurpose = Data.taggedEnum<ProviderPurpose>();

export type ProviderGate = Data.TaggedEnum<{
  Open: {};
  Consent: Readonly<{
    disclosure: Option.Option<Readonly<{ revision: string; policyUrl: string }>>;
  }>;
}>;

export const ProviderGate = Data.taggedEnum<ProviderGate>();

export type ProviderIssue =
  | "popupBlocked"
  | "cancelled"
  | "refused"
  | "consentWithdrawn"
  | "uncertain"
  | "owned"
  | "stale";

export const issueSeverity: Readonly<Record<ProviderIssue, "warning" | "error">> = {
  popupBlocked: "warning",
  cancelled: "warning",
  uncertain: "warning",
  stale: "error",
  refused: "error",
  consentWithdrawn: "error",
  owned: "error",
};

export type ProviderResult = Data.TaggedEnum<{
  Authenticated: {};
  Linked: {};
  AlreadyLinked: {};
  Connected: Readonly<{ callback: WebAuthSuccess<"oauthReview", "connect">["callback"] }>;
  ReviewUnavailable: {};
}>;

export const ProviderResult = Data.taggedEnum<ProviderResult>();

export type ProviderSignInState = Data.TaggedEnum<{
  Ready: Readonly<{
    issue: Option.Option<ProviderIssue>;
    last: Option.Option<AuthenticationProvider>;
  }>;
  Pending: Readonly<{ provider: AuthenticationProvider }>;
  Disclosed: Readonly<{
    provider: AuthenticationProvider;
    code: Redacted.Redacted<BackupRecoveryCode>;
  }>;
  Settled: Readonly<{ provider: AuthenticationProvider; result: ProviderResult }>;
}>;

export const ProviderSignInState = Data.taggedEnum<ProviderSignInState>();

export const initialProviderSignInState = ProviderSignInState.Ready({
  issue: Option.none(),
  last: Option.none(),
});

export const providerCatalog: Readonly<
  Record<AuthenticationProvider, Readonly<{ label: string }>>
> = {
  google: { label: "Google" },
  microsoft: { label: "Microsoft" },
};

const retryableIssues: ReadonlyArray<ProviderIssue> = ["popupBlocked", "cancelled", "refused"];

export const retryableIssue = (issue: ProviderIssue): boolean => retryableIssues.includes(issue);

const actionableIssues: ReadonlyArray<ProviderIssue> = ["stale"];

export const actionableIssue = (issue: ProviderIssue): boolean => actionableIssues.includes(issue);

type Client = WebAuthClient["Service"];

type StartPayload = typeof StartProviderAuthentication.Type;

type Attempt = {
  generation: number;
  active: boolean;
  finishing: boolean;
  purpose: Option.Option<ProviderPurpose>;
  provider: AuthenticationProvider;
  popup: Option.Option<ProviderPopup>;
  pairing: Option.Option<ProviderPairing>;
  current: ProviderSignInState;
};

export type ProviderSignInCommand = Data.TaggedEnum<{
  Start: Readonly<{
    generation: number;
    provider: AuthenticationProvider;
    purpose: ProviderPurpose;
    revision: Option.Option<string>;
    popup: ProviderPopup;
  }>;
  Acknowledge: Readonly<{ generation: number }>;
}>;

export const ProviderSignInCommand = Data.taggedEnum<ProviderSignInCommand>();

type Owner = {
  attempt: Attempt;
  listeners: Set<() => void>;
  settled: (result: ProviderResult) => void;
  authenticated: () => void;
};

const requireCurrentAttempt = (attempt: Attempt, generation: number): Effect.Effect<void> =>
  attempt.active && attempt.generation === generation ? Effect.void : Effect.interrupt;

const lostIssue = (purpose: Option.Option<ProviderPurpose>): ProviderIssue =>
  Option.isSome(purpose) && ProviderPurpose.$is("Approval")(purpose.value)
    ? "refused"
    : "uncertain";

const signupPayload = (
  proof: ReturnType<typeof pairingProof>,
  revision: Option.Option<string>
): StartPayload => ({
  ...proof,
  intent: "signup",
  consentRevision: Option.getOrElse(revision, () => ""),
});

const startPayload = (
  purpose: ProviderPurpose,
  pairing: ProviderPairing,
  revision: Option.Option<string>
): StartPayload => {
  const proof = pairingProof(pairing);

  return ProviderPurpose.$match(purpose, {
    Account: ({ intent }): StartPayload =>
      intent === "signup" ? signupPayload(proof, revision) : { ...proof, intent },
    Link: (): StartPayload => ({ ...proof, intent: "link" }),
    Approval: ({ choice }): StartPayload => ({
      ...proof,
      intent: "oauth",
      consentRevision: Option.getOrElse(revision, () => ""),
      requestId: choice.requestId,
    }),
  });
};

type FinishOutcome =
  | Readonly<{ type: "settled"; result: ProviderResult }>
  | Readonly<{ type: "disclosed"; code: Redacted.Redacted<BackupRecoveryCode> }>
  | Readonly<{ type: "issue"; issue: ProviderIssue }>
  | Readonly<{ type: "lost" }>;

const lostOutcome = (cause: Cause.Cause<unknown>): Effect.Effect<FinishOutcome, never> =>
  Effect.as(Effect.logDebug(cause), { type: "lost" });

const approvalRefusal = (error: unknown): Option.Option<FinishOutcome> => {
  if (HttpClientError.isHttpClientError(error)) return Option.none();

  if (Schema.is(OAuthInvalid)(error)) {
    return Option.some<FinishOutcome>({
      type: "settled",
      result: ProviderResult.ReviewUnavailable(),
    });
  }

  if (Schema.is(OAuthConsentWithdrawn)(error)) {
    return Option.some<FinishOutcome>({ type: "issue", issue: "consentWithdrawn" });
  }

  return Option.some<FinishOutcome>({ type: "issue", issue: "refused" });
};

const refusalOutcome = (
  cause: Cause.Cause<unknown>,
  classify: (error: unknown) => Option.Option<FinishOutcome>
): Effect.Effect<FinishOutcome, never> => {
  const classified = Option.flatMap(Cause.findErrorOption(cause), classify);

  if (Option.isSome(classified)) return Effect.succeed(classified.value);

  return lostOutcome(cause);
};

const finishApproval = (
  input: Readonly<{
    api: Client;
    purpose: Data.TaggedEnum.Value<ProviderPurpose, "Approval">;
    provider: AuthenticationProvider;
    pairing: ProviderPairing;
  }>
): Effect.Effect<FinishOutcome, never> =>
  input.api.oauthReview
    .connect({
      payload: {
        choice: input.purpose.choice,
        provider: { provider: input.provider, ...pairingProof(input.pairing) },
      },
    })
    .pipe(
      Effect.map((success): FinishOutcome => ({
        type: "settled",
        result: ProviderResult.Connected({ callback: success.callback }),
      })),
      Effect.catchCause((cause) => refusalOutcome(cause, approvalRefusal))
    );

const linkRefusal = (error: unknown): Option.Option<FinishOutcome> => {
  if (HttpClientError.isHttpClientError(error)) return Option.none();

  if (Schema.is(ProviderLinkConflict)(error)) {
    if (error.status === "owned") {
      return Option.some<FinishOutcome>({ type: "issue", issue: "owned" });
    }

    return Option.some<FinishOutcome>({
      type: "settled",
      result: ProviderResult.AlreadyLinked(),
    });
  }

  if (Schema.is(ProviderLinkStale)(error)) {
    return Option.some<FinishOutcome>({ type: "issue", issue: "stale" });
  }

  return Option.some<FinishOutcome>({ type: "issue", issue: "refused" });
};

const finishLink = (
  input: Readonly<{
    api: Client;
    provider: AuthenticationProvider;
    pairing: ProviderPairing;
  }>
): Effect.Effect<FinishOutcome, never> =>
  providerEndpoints({ client: input.api, provider: input.provider })
    .link({ payload: pairingProof(input.pairing) })
    .pipe(
      Effect.map((linked): FinishOutcome => ({
        type: "disclosed",
        code: linked.backupRecoveryCode,
      })),
      Effect.catchCause((cause) => refusalOutcome(cause, linkRefusal))
    );

const redeem = (
  api: Client,
  pairing: ProviderPairing
): Effect.Effect<"authenticated" | "lost", never> =>
  api.browserLogin.redeemPairing({ payload: pairingProof(pairing) }).pipe(
    Effect.map((redeemed) => redeemed.status),
    Effect.tapCause(Effect.logDebug),
    Effect.catchCause((): Effect.Effect<"authenticated" | "lost", never> => Effect.succeed("lost")),
    Effect.map((status) => (status === "authenticated" ? status : "lost"))
  );

type Completion = WebAuthSuccess<"providerAuthentication", "complete">;

const accountCompletionOutcome = (
  completion: Completion | "lost" | "refused"
): Option.Option<FinishOutcome> => {
  if (completion === "lost") return Option.some({ type: "lost" });

  if (completion === "refused") return Option.some({ type: "issue", issue: "refused" });

  if (completion.status === "created" || completion.status === "disclosed") {
    return Option.some({ type: "disclosed", code: completion.backupRecoveryCode });
  }

  return Option.none();
};

const finishAccount = (
  input: Readonly<{
    api: Client;
    provider: AuthenticationProvider;
    pairing: ProviderPairing;
  }>
): Effect.Effect<FinishOutcome, never> =>
  Effect.gen(function* () {
    const completion = yield* providerEndpoints({ client: input.api, provider: input.provider })
      .complete({ payload: pairingProof(input.pairing) })
      .pipe(
        Effect.tapError(Effect.logDebug),
        Effect.orElseSucceed(() => "refused" as const),
        Effect.tapCause(Effect.logDebug),
        Effect.catchCause(() => Effect.succeed("lost" as const))
      );

    const outcome = accountCompletionOutcome(completion);

    if (Option.isSome(outcome)) return outcome.value;

    const redeemed = yield* redeem(input.api, input.pairing);

    return redeemed === "authenticated"
      ? ({ type: "settled", result: ProviderResult.Authenticated() } as const)
      : ({ type: "lost" } as const);
  });

const finishAttempt = (
  input: Readonly<{
    api: Client;
    purpose: ProviderPurpose;
    provider: AuthenticationProvider;
    pairing: ProviderPairing;
  }>
): Effect.Effect<FinishOutcome, never> =>
  ProviderPurpose.$match(input.purpose, {
    Approval: (approval) =>
      finishApproval({
        api: input.api,
        purpose: approval,
        provider: input.provider,
        pairing: input.pairing,
      }),
    Link: () => finishLink({ api: input.api, provider: input.provider, pairing: input.pairing }),
    Account: () =>
      finishAccount({ api: input.api, provider: input.provider, pairing: input.pairing }),
  });

const publishOwned = (owner: Owner, state: ProviderSignInState): void => {
  owner.attempt.current = state;
  owner.listeners.forEach((listener) => listener());
};

const publishCurrent = (owner: Owner, generation: number, state: ProviderSignInState): boolean => {
  if (!owner.attempt.active || owner.attempt.generation !== generation) return false;

  publishOwned(owner, state);

  return true;
};

const retireAttempt = (owner: Owner): void => {
  owner.attempt.generation += 1;
  owner.attempt.finishing = false;
  owner.attempt.purpose = Option.none();
  owner.attempt.pairing = Option.none();
  Option.map(owner.attempt.popup, closeProviderPopup);
  owner.attempt.popup = Option.none();
};

const pairingExpired = (pairing: ProviderPairing): Effect.Effect<boolean, never, never> =>
  Effect.map(Clock.currentTimeMillis, (now) => DateTime.toEpochMillis(pairing.expiresAt) <= now);

const readyIssue = (
  input: Readonly<{ owner: Owner; cause: Cause.Cause<unknown> }>
): ProviderIssue => {
  const typed = Cause.findErrorOption(input.cause);
  const cancelled = Option.exists(typed, (error) => error === "cancelled");

  if (cancelled && !input.owner.attempt.finishing) return "cancelled";

  if (input.owner.attempt.finishing) return lostIssue(input.owner.attempt.purpose);

  return "refused";
};

const outcomeState = (
  provider: AuthenticationProvider,
  outcome: FinishOutcome
): ProviderSignInState => {
  switch (outcome.type) {
    case "settled":
      return ProviderSignInState.Settled({ provider, result: outcome.result });
    case "disclosed":
      return ProviderSignInState.Disclosed({ provider, code: outcome.code });
    case "issue":
      return ProviderSignInState.Ready({
        issue: Option.some(outcome.issue),
        last: Option.some(provider),
      });
    case "lost":
      return ProviderSignInState.Ready({
        issue: Option.some("uncertain"),
        last: Option.some(provider),
      });
  }
};

const fireSettled = (owner: Owner, result: ProviderResult): void => {
  try {
    if (ProviderResult.$is("Authenticated")(result)) owner.authenticated();
    owner.settled(result);
  } catch {
    return undefined;
  }
};

const applyOutcome = (
  input: Readonly<{
    owner: Owner;
    generation: number;
    provider: AuthenticationProvider;
    outcome: FinishOutcome;
  }>
): void => {
  if (!publishCurrent(input.owner, input.generation, outcomeState(input.provider, input.outcome))) {
    return;
  }

  if (input.outcome.type === "settled") fireSettled(input.owner, input.outcome.result);
};

const failAttempt = (
  input: Readonly<{
    owner: Owner;
    generation: number;
    provider: AuthenticationProvider;
    cause: Cause.Cause<unknown>;
  }>
): Effect.Effect<void> => {
  const { owner, generation, provider, cause } = input;

  if (Cause.hasInterruptsOnly(cause) || owner.attempt.generation !== generation) {
    return Effect.void;
  }

  const issue = readyIssue({ owner, cause });

  return Effect.sync(() => {
    publishCurrent(
      owner,
      generation,
      ProviderSignInState.Ready({ issue: Option.some(issue), last: Option.some(provider) })
    );
  });
};

type StartCommand = Data.TaggedEnum.Value<ProviderSignInCommand, "Start">;

const executeVerification = (
  input: Readonly<{
    owner: Owner;
    command: StartCommand;
    api: Client;
    pairing: ProviderPairing;
  }>
): Effect.Effect<
  void,
  "cancelled" | "rejected" | Effect.Error<ReturnType<ProviderEndpoints["start"]>>
> =>
  Effect.gen(function* () {
    const { owner, command, api, pairing } = input;
    const attempt = owner.attempt;
    const endpoints = providerEndpoints({ client: api, provider: command.provider });

    const authorization = yield* endpoints.start({
      payload: startPayload(command.purpose, pairing, command.revision),
    });

    yield* requireCurrentAttempt(attempt, command.generation);

    if (command.popup.closed) return yield* Effect.fail("cancelled" as const);
    command.popup.location.replace(authorization.authorizationUrl);

    yield* awaitProviderVerification({
      status: endpoints.status,
      pairing,
      poll: createProviderPoll(),
    });
  });

const executeStart = (
  input: Readonly<{ owner: Owner; command: StartCommand; client: WebAuthClient }>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { owner, command, client } = input;
    const attempt = owner.attempt;
    yield* requireCurrentAttempt(attempt, command.generation);
    const api = yield* client;

    const pairing = yield* api.browserLogin.startPairing();
    yield* requireCurrentAttempt(attempt, command.generation);
    attempt.pairing = Option.some(pairing);

    yield* executeVerification({ owner, command, api, pairing });

    yield* requireCurrentAttempt(attempt, command.generation);
    closeProviderPopup(command.popup);
    attempt.finishing = true;
    yield* requireCurrentAttempt(attempt, command.generation);

    const outcome = yield* finishAttempt({
      api,
      purpose: command.purpose,
      provider: command.provider,
      pairing,
    });

    yield* Effect.sync(() =>
      applyOutcome({ owner, generation: command.generation, provider: command.provider, outcome })
    );
  }).pipe(
    Effect.ensuring(Effect.sync(() => closeProviderPopup(input.command.popup))),
    Effect.tapCause(Effect.logDebug),
    Effect.catchCause((cause) =>
      failAttempt({
        owner: input.owner,
        generation: input.command.generation,
        provider: input.command.provider,
        cause,
      })
    )
  );

const acknowledgeExpired = (owner: Owner, generation: number): void => {
  publishCurrent(
    owner,
    generation,
    ProviderSignInState.Ready({
      issue: Option.some(lostIssue(owner.attempt.purpose)),
      last: Option.some(owner.attempt.provider),
    })
  );
};

const settleAcknowledged = (owner: Owner, generation: number, redeemed: boolean): void => {
  const provider = owner.attempt.provider;

  if (!redeemed) {
    acknowledgeExpired(owner, generation);

    return;
  }

  const result = ProviderResult.Authenticated();
  publishOwned(owner, ProviderSignInState.Settled({ provider, result }));
  fireSettled(owner, result);
};

const publishCurrentAttempt = (owner: Owner, generation: number): boolean =>
  owner.attempt.active && owner.attempt.generation === generation;

const executeAcknowledge = (
  input: Readonly<{ owner: Owner; generation: number; client: WebAuthClient }>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { owner, generation, client } = input;
    const attempt = owner.attempt;
    yield* requireCurrentAttempt(attempt, generation);

    if (Option.isNone(attempt.pairing)) return;

    const pairing = attempt.pairing.value;
    const api = yield* client;

    if (yield* pairingExpired(pairing)) {
      yield* Effect.sync(() => acknowledgeExpired(owner, generation));

      return;
    }

    const redeemed = yield* redeem(api, pairing);

    yield* Effect.sync(() => {
      if (publishCurrentAttempt(owner, generation)) {
        settleAcknowledged(owner, generation, redeemed === "authenticated");
      }
    });
  }).pipe(
    Effect.tapCause(Effect.logDebug),
    Effect.catchCause((cause) =>
      failAttempt({
        owner: input.owner,
        generation: input.generation,
        provider: input.owner.attempt.provider,
        cause,
      })
    )
  );

const makeCommandHandler = (
  client: WebAuthClient,
  owner: Owner
): ((command: ProviderSignInCommand) => Effect.Effect<void>) => {
  const handler = (command: ProviderSignInCommand): Effect.Effect<void> =>
    ProviderSignInCommand.$match(command, {
      Start: (start) => executeStart({ owner, command: start, client }),
      Acknowledge: ({ generation }) => executeAcknowledge({ owner, generation, client }),
    });

  return handler;
};

export type ProviderSignInOwnerInput = Readonly<{
  client: WebAuthClient;
  onSettled: (result: ProviderResult) => void;
  onAuthenticated: () => void;
}>;

export type ProviderSignInOwner = Readonly<{
  atom: Atom.AtomResultFn<ProviderSignInCommand, void, never>;
  state: () => ProviderSignInState;
  subscribe: (listener: () => void) => () => void;
  active: () => boolean;
  begin: (
    input: Readonly<{
      provider: AuthenticationProvider;
      purpose: ProviderPurpose;
      revision: Option.Option<string>;
      popup: ProviderPopup;
    }>
  ) => Option.Option<ProviderSignInCommand>;
  popupBlocked: (provider: AuthenticationProvider) => void;
  cancel: () => boolean;
  reset: () => boolean;
  acknowledge: () => Option.Option<ProviderSignInCommand>;
  observeSettlement: (
    input: Readonly<{ settled: (result: ProviderResult) => void; authenticated: () => void }>
  ) => void;
  mount: (interrupt: () => void) => () => void;
}>;

const beginAttempt = (
  owner: Owner,
  input: Readonly<{
    provider: AuthenticationProvider;
    purpose: ProviderPurpose;
    revision: Option.Option<string>;
    popup: ProviderPopup;
  }>
): Option.Option<ProviderSignInCommand> => {
  const attempt = owner.attempt;

  if (!attempt.active || !ProviderSignInState.$is("Ready")(attempt.current)) {
    closeProviderPopup(input.popup);

    return Option.none();
  }

  retireAttempt(owner);
  attempt.provider = input.provider;
  attempt.purpose = Option.some(input.purpose);
  attempt.popup = Option.some(input.popup);
  attempt.finishing = false;

  publishOwned(owner, ProviderSignInState.Pending({ provider: input.provider }));

  return Option.some(
    ProviderSignInCommand.Start({
      generation: attempt.generation,
      provider: input.provider,
      purpose: input.purpose,
      revision: input.revision,
      popup: input.popup,
    })
  );
};

const cancelAttempt = (owner: Owner): boolean => {
  const attempt = owner.attempt;

  if (!attempt.active || !ProviderSignInState.$is("Pending")(attempt.current)) return false;

  const provider = attempt.provider;
  const issue = attempt.finishing ? lostIssue(attempt.purpose) : ("cancelled" as const);

  retireAttempt(owner);
  publishOwned(
    owner,
    ProviderSignInState.Ready({ issue: Option.some(issue), last: Option.some(provider) })
  );

  return true;
};

const resetAttempt = (owner: Owner): boolean => {
  const attempt = owner.attempt;
  const busy = ProviderSignInState.$is("Pending")(attempt.current);

  retireAttempt(owner);

  if (attempt.active) {
    publishOwned(owner, ProviderSignInState.Ready({ issue: Option.none(), last: Option.none() }));
  }

  return busy;
};

const acknowledgeLink = (owner: Owner): void => {
  const provider = owner.attempt.provider;
  const result = ProviderResult.Linked();
  retireAttempt(owner);
  publishOwned(owner, ProviderSignInState.Settled({ provider, result }));
  fireSettled(owner, result);
};

const acknowledgeAttempt = (owner: Owner): Option.Option<ProviderSignInCommand> => {
  const attempt = owner.attempt;

  if (!attempt.active || !ProviderSignInState.$is("Disclosed")(attempt.current)) {
    return Option.none();
  }

  if (Option.exists(attempt.purpose, ProviderPurpose.$is("Link"))) {
    acknowledgeLink(owner);

    return Option.none();
  }

  publishOwned(owner, ProviderSignInState.Pending({ provider: attempt.provider }));

  return Option.some(ProviderSignInCommand.Acknowledge({ generation: attempt.generation }));
};

const publishPopupBlocked = (owner: Owner, provider: AuthenticationProvider): void => {
  if (!owner.attempt.active || !ProviderSignInState.$is("Ready")(owner.attempt.current)) return;

  publishOwned(
    owner,
    ProviderSignInState.Ready({
      issue: Option.some("popupBlocked"),
      last: Option.some(provider),
    })
  );
};

const mountOwner = (owner: Owner, retire: () => void, interrupt: () => void): (() => void) => {
  const retireMounted = (): void => {
    if (!owner.attempt.active) return;

    retire();
    interrupt();
  };

  owner.attempt.active = true;
  window.addEventListener("pagehide", retireMounted);
  window.addEventListener(authenticationEndedEvent, retireMounted);

  return (): void => {
    window.removeEventListener("pagehide", retireMounted);
    window.removeEventListener(authenticationEndedEvent, retireMounted);
    retireMounted();
  };
};

export const openProviderSignIn = ({
  client,
  onSettled,
  onAuthenticated,
}: ProviderSignInOwnerInput): ProviderSignInOwner => {
  const owner: Owner = {
    attempt: {
      generation: 0,
      active: false,
      finishing: false,
      purpose: Option.none(),
      provider: "google",
      popup: Option.none(),
      pairing: Option.none(),
      current: initialProviderSignInState,
    },
    listeners: new Set(),
    settled: onSettled,
    authenticated: onAuthenticated,
  };

  const attempt = owner.attempt;

  const atom = client.runtime.fn<ProviderSignInCommand>()(
    (command) => makeCommandHandler(client, owner)(command),
    { concurrent: false }
  );

  const retire = (): void => {
    attempt.active = false;
    retireAttempt(owner);
  };

  return {
    atom,
    state: () => attempt.current,
    subscribe: (listener) => {
      owner.listeners.add(listener);

      return () => {
        owner.listeners.delete(listener);
      };
    },
    active: () => attempt.active,
    begin: (input) => beginAttempt(owner, input),
    popupBlocked: (provider) => publishPopupBlocked(owner, provider),
    cancel: () => cancelAttempt(owner),
    reset: () => resetAttempt(owner),
    acknowledge: () => acknowledgeAttempt(owner),
    observeSettlement: (input) => {
      owner.settled = input.settled;
      owner.authenticated = input.authenticated;
    },
    mount: (interrupt) => mountOwner(owner, retire, interrupt),
  };
};
