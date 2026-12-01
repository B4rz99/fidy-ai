import { Atom } from "effect/reactivity";

export type WhatsAppStanding = "connected" | "missing" | "unobserved";

export const whatsappStanding = Atom.make<WhatsAppStanding>("unobserved").pipe(Atom.keepAlive);
