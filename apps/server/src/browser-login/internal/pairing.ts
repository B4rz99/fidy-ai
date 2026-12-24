import {
  BrowserLoginPublicCodeSymbols,
  type LoginNumberChallenge,
} from "~/browser-login/model.pure";

import {
  formatPublicCode,
  selectLoginNumberChallenge,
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

export const sampleLoginNumberChallenge = (): LoginNumberChallenge => {
  let challenge = Option.none<LoginNumberChallenge>();

  while (Option.isNone(challenge)) {
    challenge = selectLoginNumberChallenge({
      numberBytes: randomBytes(),
      positionBytes: randomBytes(),
    });
  }

  return challenge.value;
};
