import { appProviderReturn } from "@fidy/server/client";
import { Context, Effect, Layer } from "effect";
import { HttpClient, type HttpClientError } from "effect/http";
import { failureDiagnostic } from "../transport/diagnostics";
import {
  ProviderSheet,
  SheetDismissed,
  type SheetOutcome,
  SheetReturned,
} from "../features/authentication/contract";
import type { FixtureName } from "./login-approval";

const dismissedIdentity = "dismiss";

const failedSheet = (cause: HttpClientError.HttpClientError): Effect.Effect<SheetOutcome> =>
  Effect.logWarning("The fixture provider sheet failed", failureDiagnostic(cause)).pipe(
    Effect.as(SheetDismissed.make({}))
  );

const sheetOutcome = (location: string): SheetOutcome =>
  location.startsWith(appProviderReturn)
    ? SheetReturned.make({ url: location })
    : SheetDismissed.make({});

const fixtureSheets = (client: HttpClient.HttpClient) => {
  const follow = Effect.fnUntraced(function* (url: string, cookie: string) {
    const response = yield* client.get(url, { headers: cookie === "" ? {} : { cookie } });

    return {
      location: response.headers["location"] ?? appProviderReturn,
      cookie: (response.headers["set-cookie"] ?? "").split(";")[0] ?? "",
    };
  });

  return (identity: FixtureName): ProviderSheet["Service"] =>
    ProviderSheet.of({
      open: (url) =>
        Effect.gen(function* () {
          const authorized = yield* follow(url, "");

          if (authorized.location.startsWith(appProviderReturn)) {
            return sheetOutcome(authorized.location);
          }

          if (identity === dismissedIdentity) return SheetDismissed.make({});

          const page = new URL(authorized.location);
          const approval = new URL(`${page.pathname}/approve${page.search}`, page.origin);
          approval.searchParams.set("as", identity);

          const approved = yield* follow(approval.href, "");
          const returned = yield* follow(approved.location, authorized.cookie);

          return sheetOutcome(returned.location);
        }).pipe(Effect.catch(failedSheet)),
    });
};

export class ProviderSheets extends Context.Service<
  ProviderSheets,
  { readonly as: (identity: FixtureName) => ProviderSheet["Service"] }
>()("@fidy/mobile/commands/provider-sheet/ProviderSheets") {
  static readonly fixture: Layer.Layer<ProviderSheets, never, HttpClient.HttpClient> = Layer.effect(
    this,
    Effect.map(Effect.service(HttpClient.HttpClient), (client) =>
      ProviderSheets.of({ as: fixtureSheets(client) })
    )
  );

  static readonly native: Layer.Layer<ProviderSheets, never, ProviderSheet> = Layer.effect(
    this,
    Effect.map(Effect.service(ProviderSheet), (sheet) => ProviderSheets.of({ as: () => sheet }))
  );
}
