import { Context, Effect, Layer, Option, Ref } from "effect";
import { ExternalPage } from "@/features/authentication/contract";
import { WhatsApp } from "@/features/authentication/whatsapp";

export class OpenedPage extends Context.Service<
  OpenedPage,
  {
    readonly record: (url: string) => Effect.Effect<void>;
    readonly latest: Effect.Effect<Option.Option<string>>;
  }
>()("@fidy/mobile/commands/opened-page.fixture/OpenedPage") {
  static readonly fixture: Layer.Layer<OpenedPage | ExternalPage | WhatsApp> = Layer.unwrap(
    Option.none<string>().pipe(
      Ref.make,
      Effect.map((latest) => {
        const record = (url: string): Effect.Effect<void> => Ref.set(latest, Option.some(url));

        return Layer.mergeAll(
          Layer.succeed(this, this.of({ record, latest: Ref.get(latest) })),
          Layer.succeed(ExternalPage, ExternalPage.of({ open: record })),
          Layer.succeed(WhatsApp, WhatsApp.of({ open: record }))
        );
      })
    )
  );
}
