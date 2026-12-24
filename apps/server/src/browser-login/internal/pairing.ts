import {
  BrowserLoginPublicCodeSymbols,
  LoginConfirmationNumbers,
} from "~/browser-login/model.pure";

import {
  formatPublicCode,
  selectConfirmationNumbers,
  selectPublicCodeSymbols,
} from "~/browser-login/decisions.pure";
import { Schema } from "effect";

const codeSymbols = 8;

const offeredNumbers = 3;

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

export const sampleConfirmationNumbers = (): LoginConfirmationNumbers => {
  let numbers = selectConfirmationNumbers(randomBytes());

  while (numbers.length < offeredNumbers) {
    numbers = selectConfirmationNumbers(randomBytes());
  }

  return Schema.decodeUnknownSync(LoginConfirmationNumbers)(numbers.slice(0, offeredNumbers));
};
