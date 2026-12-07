import { Effect, Schema } from "effect";
import { expect, it } from "vitest";
import "../../src/shell/api";
import { installedOrigins } from "../../src/shell/browser-transport/contract";
import { PaywallRequired } from "../../src/shell/public-http/contract";
import { upgradeDestinationNext } from "./contract";
import { paywallTierRefusal } from "./internal/responses";

const destination = new URL("/upgrade", installedOrigins.production.browser);

const entries = upgradeDestinationNext({ destination, kind: "paywall_required" });

it("carries the upgrade destination on the paywall refusal wire body", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = paywallTierRefusal({ next: entries });

      expect(response.status).toBe(402);
      const body = yield* Effect.tryPromise(() => response.json());

      expect(body).toEqual({
        error: { code: "paywall_required", message: "This operation requires Pro access." },
        next: [
          {
            destination: "https://app.fidyapp.com/upgrade",
            reason:
              "This operation requires Pro access; send the User to this destination to subscribe.",
          },
        ],
      });

      yield* Schema.decodeUnknownEffect(PaywallRequired)(body);
    })
  ));
