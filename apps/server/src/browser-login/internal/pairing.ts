import { BrowserLoginPublicCodeSymbols } from "~/browser-login/model.pure";

import { formatPublicCode, selectPublicCodeSymbols } from "~/browser-login/decisions.pure";
import { Schema } from "effect";

const codeSymbols = 8;

const sampleBytes = 16;

export const samplePublicCode = (): string => {
  let symbols = "";

  while (symbols.length < codeSymbols) {
    symbols += selectPublicCodeSymbols({
      bytes: Array.from(crypto.getRandomValues(new Uint8Array(sampleBytes))),
      maximum: codeSymbols - symbols.length,
    });
  }

  return formatPublicCode(Schema.decodeSync(BrowserLoginPublicCodeSymbols)(symbols));
};
