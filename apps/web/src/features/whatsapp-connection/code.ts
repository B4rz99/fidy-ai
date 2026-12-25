import type { Atom } from "effect/reactivity";
import { type WhatsAppStanding, whatsappStanding } from "./state";

export const whatsappConnectionInitialValue = (
  standing: WhatsAppStanding
): readonly [Atom.Atom<unknown>, unknown] => [whatsappStanding, standing];
