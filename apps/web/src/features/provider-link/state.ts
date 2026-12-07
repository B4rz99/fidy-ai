import { Atom } from "effect/reactivity";

export type ProviderCredentialStanding = "established" | "missing" | "unobserved";

export const providerCredentialStanding = Atom.make<ProviderCredentialStanding>("unobserved").pipe(
  Atom.keepAlive
);
