import { Atom } from "effect/reactivity";

export type WhatsAppStanding =
  | Readonly<{ status: "connected" | "missing" | "unobserved" }>
  | Readonly<{ status: "confirming"; phoneSuffix: string }>;

export const whatsappStanding = Atom.make<WhatsAppStanding>({ status: "unobserved" }).pipe(
  Atom.keepAlive
);
