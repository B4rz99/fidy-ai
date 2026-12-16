import { Option } from "effect";
import { Atom } from "effect/reactivity";
import type { ProviderPoll } from "@/browser/provider-popup";

export type ProviderCredentialStanding = "established" | "missing" | "unobserved";

export const providerCredentialStanding = Atom.make<ProviderCredentialStanding>("unobserved").pipe(
  Atom.keepAlive
);

export type ProviderPolling = Readonly<{ makePoll: () => ProviderPoll }>;

export const providerPolling = Atom.make<Option.Option<ProviderPolling>>(Option.none()).pipe(
  Atom.keepAlive
);
