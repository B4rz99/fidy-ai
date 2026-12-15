import type { WebSessionAuthority, WebSessionSubject } from "./declarations";
import type { OwnedStatement } from "~/shell/owner-write/contract";

export type AuthenticatedWebSession = WebSessionSubject;

export const appCarrierHeader = "x-fidy-session-carrier";

export type BoundWebSessionLookup = Readonly<{
  statement: OwnedStatement;
  digest: Uint8Array;
  authority: WebSessionAuthority;
}>;
