import { UnknownJsonString, jsonStringSchema } from "@/schema-compatibility";
import { Data, Effect, Function, Result, Schema } from "effect";

export type CardFields = Readonly<{
  number: string;
  cvc: string;
  expirationMonth: string;
  expirationYear: string;
  cardholderName: string;
}>;

export class CardTokenizationFailed extends Data.TaggedError("CardTokenizationFailed")<{}> {}

export class WompiResponseInterrupted extends Data.TaggedError("WompiResponseInterrupted")<{}> {}

const ignoreCancellation = (): void => {};

const maximumTokenCharacters = 4096;

const wompiExpirationYearCharacters = 2;

const WompiCardRequest = Schema.Struct({
  number: Schema.String,
  cvc: Schema.String,
  exp_month: Schema.String,
  exp_year: Schema.String,
  card_holder: Schema.String,
});

const encodeCardRequest = Schema.encodeEffect(jsonStringSchema(WompiCardRequest));

const WompiTokenResponse = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maximumTokenCharacters)),
    brand: Schema.Literals(["VISA", "MASTERCARD"]),
  }),
});

const decodeTokenResponse = Schema.decodeUnknownResult(WompiTokenResponse);

const decodeJson = Schema.decodeUnknownResult(UnknownJsonString);

const maximumResponseBytes = 16_384;

const decodeChunks = (chunks: ReadonlyArray<Uint8Array>, byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(bytes);
};

export const readBoundedWompiResponse = (
  response: Response
): Effect.Effect<string, CardTokenizationFailed | WompiResponseInterrupted> =>
  Effect.callback<string, CardTokenizationFailed | WompiResponseInterrupted>((resume) => {
    if (response.body === null) {
      resume(Effect.fail(new CardTokenizationFailed()));

      return;
    }

    const reader = response.body.getReader();
    const chunks: Array<Uint8Array> = [];
    let total = 0;
    let settled = false;

    const releaseReader = (): void => {
      try {
        reader.releaseLock();
      } catch {}
    };

    const cancelAndRelease = (): void => {
      reader.cancel().catch(() => undefined);
      releaseReader();
    };

    const fail = (failure: CardTokenizationFailed | WompiResponseInterrupted): void => {
      if (settled) return;
      settled = true;
      cancelAndRelease();
      resume(Effect.fail(failure));
    };

    const interrupt = (): void => fail(new WompiResponseInterrupted());

    const declaredLength = Number(response.headers.get("content-length") ?? 0);

    if (declaredLength > maximumResponseBytes) {
      fail(new CardTokenizationFailed());
    } else {
      const readNext = (): void => {
        reader.read().then((next) => {
          if (settled) return;

          if (next.done) {
            settled = true;
            releaseReader();
            resume(Effect.succeed(decodeChunks(chunks, total)));

            return;
          }

          total += next.value.byteLength;

          if (total > maximumResponseBytes) {
            fail(new CardTokenizationFailed());

            return;
          }

          if (next.value.byteLength > 0) chunks.push(next.value);
          readNext();
        }, interrupt);
      };

      readNext();
    }

    return Effect.sync(() => {
      settled = true;
      cancelAndRelease();
    });
  });

export const wompiTokenizationOrigin = (
  publicKey: string
): Effect.Effect<string, CardTokenizationFailed> => {
  if (publicKey.startsWith("pub_test_")) {
    return Effect.succeed("https://sandbox.wompi.co");
  }

  if (publicKey.startsWith("pub_prod_")) return Effect.succeed("https://production.wompi.co");

  return Effect.fail(new CardTokenizationFailed());
};

export type WompiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const tokenizeCardWithWompi: {
  (
    card: CardFields,
    fetchImplementation: WompiFetch
  ): (publicKey: string) => Effect.Effect<string, CardTokenizationFailed>;
  (
    publicKey: string,
    card: CardFields,
    fetchImplementation: WompiFetch
  ): Effect.Effect<string, CardTokenizationFailed>;
} = Function.dual(3, (publicKey: string, card: CardFields, fetchImplementation: WompiFetch) =>
  Effect.gen(function* () {
    const origin = yield* wompiTokenizationOrigin(publicKey);
    const signal = yield* Effect.abortSignal;

    const body = yield* encodeCardRequest({
      number: card.number.replaceAll(/\s|-/gu, ""),
      cvc: card.cvc,
      exp_month: card.expirationMonth.padStart(2, "0"),
      exp_year: card.expirationYear.slice(-wompiExpirationYearCharacters),
      card_holder: card.cardholderName,
    });

    const response = yield* Effect.tryPromise({
      try: () =>
        fetchImplementation(`${origin}/v1/tokens/cards`, {
          method: "POST",
          signal,
          redirect: "manual",
          credentials: "omit",
          cache: "no-store",
          headers: {
            authorization: `Bearer ${publicKey}`,
            "content-type": "application/json",
          },
          body,
        }),
      catch: () => new CardTokenizationFailed(),
    });

    if (!response.ok) {
      yield* Effect.sync(() => {
        response.body?.cancel().catch(ignoreCancellation);
      });

      return yield* new CardTokenizationFailed();
    }

    const text = yield* readBoundedWompiResponse(response);
    const json = decodeJson(text);

    if (Result.isFailure(json)) return yield* new CardTokenizationFailed();
    const decoded = decodeTokenResponse(json.success);

    if (Result.isFailure(decoded)) return yield* new CardTokenizationFailed();

    return decoded.success.data.id;
  }).pipe(
    Effect.scoped,
    Effect.timeout("15 seconds"),
    Effect.catchTag(["SchemaError", "TimeoutError", "WompiResponseInterrupted"], () =>
      Effect.fail(new CardTokenizationFailed())
    )
  )
);
