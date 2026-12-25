import {
  BrowserLoginPublicCodeSymbols,
  type ConfirmationNumberChallenge,
  type LoginConfirmationNumbers,
} from "~/browser-login/model.pure";

import {
  formatPublicCode,
  orderConfirmationNumbers,
  selectConfirmationNumberChallenge,
  selectPublicCodeSymbols,
} from "~/browser-login/decisions.pure";
import { Option, Schema } from "effect";

const codeSymbols = 8;

const sampleBytes = 16;

const randomBytes = (): ReadonlyArray<number> =>
  Array.from(crypto.getRandomValues(new Uint8Array(sampleBytes)));

export const samplePublicCode = (): string => {
  let symbols = "";

  while (symbols.length < codeSymbols) {
    symbols += selectPublicCodeSymbols({
      bytes: randomBytes(),
      maximum: codeSymbols - symbols.length,
    });
  }

  return formatPublicCode(Schema.decodeSync(BrowserLoginPublicCodeSymbols)(symbols));
};

const sampleUntilSome = <Value>(
  select: (bytes: ReadonlyArray<number>) => Option.Option<Value>
): Value => {
  let selected = select(randomBytes());

  while (Option.isNone(selected)) selected = select(randomBytes());

  return selected.value;
};

export const sampleConfirmationNumberChallenge = (): ConfirmationNumberChallenge =>
  sampleUntilSome(selectConfirmationNumberChallenge);

export const shuffleConfirmationNumbers = (
  numbers: LoginConfirmationNumbers
): LoginConfirmationNumbers =>
  sampleUntilSome((bytes) => orderConfirmationNumbers({ numbers, bytes }));
