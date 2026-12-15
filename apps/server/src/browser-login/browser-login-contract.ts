import { RequestBodyPolicy } from "../../cloudflare/http/contract";
import { Schema } from "effect";
import type { WebSessionCarrier } from "~/shell/canonical-policy/contract";

export const pairingRedemptionPaths = {
  browser: "/browser/redeem",
  app: "/app/redeem",
} as const satisfies Record<WebSessionCarrier, string>;

export const proofPolicy = Schema.decodeSync(RequestBodyPolicy)({
  maximumBytes: 1024,
  deadlineMilliseconds: 2000,
});
