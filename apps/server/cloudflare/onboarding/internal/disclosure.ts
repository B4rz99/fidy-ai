import { Context } from "effect";
import type { DisclosureSnapshot } from "../../../src/core/consent/contract";
import { whatsappSignupDisclosure } from "../../../src/shell/consent/operations";

export const SignupDisclosure = Context.Reference<DisclosureSnapshot>(
  "@fidy/server/onboarding/SignupDisclosure",
  { defaultValue: () => whatsappSignupDisclosure() }
);
