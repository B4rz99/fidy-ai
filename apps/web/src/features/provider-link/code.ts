import { Option } from "effect";
import type { Atom } from "effect/reactivity";
import type { ProviderPoll } from "@/browser/provider-popup";
import { providerCredentialStanding, providerPolling } from "./state";

export const providerLinkInitialValues = ({
  standing,
  makePoll,
}: Readonly<{
  standing: "established" | "missing";
  makePoll: () => ProviderPoll;
}>): ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]> => [
  [providerCredentialStanding, standing],
  [providerPolling, Option.some({ makePoll })],
];
