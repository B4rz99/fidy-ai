import { useAtomSet } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Option } from "effect";
import { Atom } from "effect/reactivity";
import { type RefCallback, useCallback, useContext, useState, useSyncExternalStore } from "react";
import { openProviderPopup } from "@/browser/provider-popup";
import { SessionContext, type SessionContextValue } from "@/session/session-context";
import type { AuthenticationProvider } from "@/transport/client";
import {
  ProviderGate,
  type ProviderPurpose,
  type ProviderResult,
  type ProviderSignInCommand,
  type ProviderSignInOwner,
  ProviderSignInState,
  openProviderSignIn,
  retryableIssue,
} from "./sign-in";

export type ProviderSignInConsent = Readonly<{
  accepted: boolean;
  accept: (accepted: boolean) => void;
  policyUrl: string;
  disabled: boolean;
}>;

export type ProviderSignIn = Readonly<{
  state: ProviderSignInState;
  available: boolean;
  consent: Option.Option<ProviderSignInConsent>;
  choose: (provider: AuthenticationProvider) => void;
  retry: () => void;
  cancel: () => void;
  acknowledge: () => void;
  reset: () => void;
}>;

export type MountedProviderSignIn = ProviderSignIn &
  Readonly<{ mounted: RefCallback<HTMLElement> }>;

type SignInDispatch = (command: ProviderSignInCommand | Atom.Reset | Atom.Interrupt) => void;

const gateRevision = (gate: ProviderGate): Option.Option<string> => {
  if (!ProviderGate.$is("Consent")(gate)) return Option.none();

  return Option.map(gate.disclosure, (shown) => shown.revision);
};

const gateOpen = (gate: ProviderGate, consentAccepted: boolean): boolean => {
  if (ProviderGate.$is("Open")(gate)) return true;

  return Option.isSome(gate.disclosure) && consentAccepted;
};

const consentFor = (
  input: Readonly<{
    gate: ProviderGate;
    accepted: boolean;
    accept: (accepted: boolean) => void;
    disabled: boolean;
  }>
): Option.Option<ProviderSignInConsent> => {
  if (!ProviderGate.$is("Consent")(input.gate) || Option.isNone(input.gate.disclosure)) {
    return Option.none();
  }

  return Option.some({
    accepted: input.accepted,
    accept: input.accept,
    policyUrl: input.gate.disclosure.value.policyUrl,
    disabled: input.disabled,
  });
};

const chooseProvider = (
  input: Readonly<{
    owner: ProviderSignInOwner;
    purpose: Option.Option<ProviderPurpose>;
    gate: ProviderGate;
    consentAccepted: boolean;
    dispatch: SignInDispatch;
    provider: AuthenticationProvider;
  }>
): void => {
  if (Option.isNone(input.purpose)) return;

  if (!ProviderSignInState.$is("Ready")(input.owner.state())) return;

  if (!gateOpen(input.gate, input.consentAccepted)) return;

  const popup = openProviderPopup();

  if (Option.isNone(popup)) {
    input.owner.popupBlocked(input.provider);

    return;
  }

  const command = input.owner.begin({
    provider: input.provider,
    purpose: input.purpose.value,
    revision: gateRevision(input.gate),
    popup: popup.value,
  });

  if (Option.isSome(command)) input.dispatch(command.value);
};

type OwnerBinding = Readonly<{
  owner: ProviderSignInOwner;
  subscribe: (listener: () => void) => () => void;
}>;

const authenticatedWith =
  (session: Option.Option<SessionContextValue>): (() => void) =>
  (): void => {
    Option.map(session, (established) => established.completeLogin());
  };

const useSignInOwner = (onSettled: (result: ProviderResult) => void): OwnerBinding => {
  const router = useRouter();
  const session = useContext(SessionContext);

  const [owner] = useState(() =>
    openProviderSignIn({
      client: router.options.context.webAuthClient,
      onSettled,
      onAuthenticated: authenticatedWith(session),
    })
  );

  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      owner.observeSettlement({ settled: onSettled, authenticated: authenticatedWith(session) });

      return owner.subscribe(listener);
    },
    [owner, onSettled, session]
  );

  return { owner, subscribe };
};

type OwnerLifetime = Readonly<{ attached: boolean; mounted: RefCallback<HTMLElement> }>;

const useOwnerLifetime = (owner: ProviderSignInOwner, dispatch: SignInDispatch): OwnerLifetime => {
  const [attached, setAttached] = useState(false);

  const mounted = useCallback<RefCallback<HTMLElement>>(
    (node) => {
      if (node === null) return;

      const unmount = owner.mount(() => dispatch(Atom.Interrupt));
      setAttached(true);

      return (): void => {
        unmount();
        setAttached(false);
      };
    },
    [dispatch, owner]
  );

  return { attached, mounted };
};

export const useProviderSignIn = ({
  purpose,
  gate,
  onSettled,
}: Readonly<{
  purpose: Option.Option<ProviderPurpose>;
  gate: ProviderGate;
  onSettled: (result: ProviderResult) => void;
}>): MountedProviderSignIn => {
  const { owner, subscribe } = useSignInOwner(onSettled);
  const dispatch = useAtomSet(owner.atom);
  const { attached, mounted } = useOwnerLifetime(owner, dispatch);
  const state = useSyncExternalStore(subscribe, owner.state);
  const [consentAccepted, setConsentAccepted] = useState(false);

  const choose = (provider: AuthenticationProvider): void => {
    chooseProvider({ owner, purpose, gate, consentAccepted, dispatch, provider });
  };

  return {
    state,
    available:
      attached &&
      owner.active() &&
      ProviderSignInState.$is("Ready")(state) &&
      Option.isSome(purpose) &&
      gateOpen(gate, consentAccepted),
    mounted,
    consent: consentFor({
      gate,
      accepted: consentAccepted,
      accept: setConsentAccepted,
      disabled: !ProviderSignInState.$is("Ready")(state),
    }),
    ...signInActions({
      owner,
      state,
      dispatch,
      choose,
      resetConsent: () => setConsentAccepted(false),
    }),
  };
};

const signInActions = (
  input: Readonly<{
    owner: ProviderSignInOwner;
    state: ProviderSignInState;
    dispatch: SignInDispatch;
    choose: (provider: AuthenticationProvider) => void;
    resetConsent: () => void;
  }>
): Pick<ProviderSignIn, "choose" | "retry" | "cancel" | "acknowledge" | "reset"> => {
  const { owner, dispatch } = input;

  return {
    choose: input.choose,
    retry: (): void => {
      if (!ProviderSignInState.$is("Ready")(input.state)) return;

      if (Option.isSome(input.state.issue) && retryableIssue(input.state.issue.value)) {
        Option.map(input.state.last, input.choose);
      }
    },
    cancel: (): void => {
      if (owner.cancel()) dispatch(Atom.Interrupt);
    },
    acknowledge: (): void => {
      const command = owner.acknowledge();

      if (Option.isSome(command)) dispatch(command.value);
    },
    reset: (): void => {
      if (owner.reset()) dispatch(Atom.Interrupt);
      input.resetConsent();
    },
  };
};
