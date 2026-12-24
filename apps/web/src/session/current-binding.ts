import { useRouter } from "@tanstack/react-router";
import { Effect, Option } from "effect";
import { createContext, useContext } from "react";
import type { BrowserSessionEntryFailure } from "@/transport/session-entry";

export type CurrentBinding = Readonly<{
  read: Effect.Effect<string, BrowserSessionEntryFailure>;
}>;

export const CurrentBindingContext = createContext<Option.Option<CurrentBinding>>(Option.none());

type SessionIssuance = Readonly<{ sessionIssued: Effect.Effect<boolean> }>;

export const useSessionIssuance = (): SessionIssuance => {
  const { sessionBinding } = useRouter().options.context;
  const current = useContext(CurrentBindingContext);

  if (Option.isNone(current)) {
    throw new Error("useSessionIssuance must be used within BrowserSessionBoundary");
  }

  return {
    sessionIssued: current.value.read.pipe(
      Effect.map((binding) => binding !== "none" && binding !== sessionBinding),
      Effect.tapError(Effect.logDebug),
      Effect.orElseSucceed(() => false)
    ),
  };
};
