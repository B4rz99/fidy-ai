import { RegistryContext } from "@effect/atom-react";
import { Option } from "effect";
import { type JSX, type ReactNode, useSyncExternalStore } from "react";
import { currentRegistry, subscribeRegistry } from "./app-runtime";

export const AppProvider = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element =>
  Option.match(useSyncExternalStore(subscribeRegistry, currentRegistry), {
    onNone: () => <></>,
    onSome: (registry) => (
      <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>
    ),
  });
