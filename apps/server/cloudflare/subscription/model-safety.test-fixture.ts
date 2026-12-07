import { Option, Schema } from "effect";

const ChatRequest = Schema.fromJsonString(
  Schema.Struct({
    messages: Schema.Array(Schema.Struct({ content: Schema.NullOr(Schema.String) })),
  })
);

const exempt =
  /^(?:\$ ?(?:\d{1,3}(?:[.,]\d{3}){0,2}|\d{1,9})(?:[.,]\d{1,2})?|(?:(?:19|20)\d\d([-/])\d\d\1\d\d|\d\d\/\d\d\/(?:19|20)\d\d)(?:[ T]\d\d:\d\d(?::\d\d)?)?)$/u;

const completeDigits = 10;

const unsafeRun = (run: string): boolean => {
  const digits = Array.from(run.matchAll(/\p{Nd}/gu)).length;
  const core = run.replaceAll(/^[^$\p{Nd}]+|[^\p{Nd}]+$/gu, "").replaceAll(/\s+/gu, " ");

  return digits >= completeDigits && !exempt.test(core);
};

const unsafeText = (text: string): boolean =>
  text
    .normalize("NFKC")
    .replaceAll(/\p{Cf}/gu, "")
    .split(/\p{L}+/u)
    .some(unsafeRun);

export const breaksModelSafety = (body: string): boolean =>
  Option.match(Schema.decodeOption(ChatRequest)(body), {
    onNone: () => true,
    onSome: ({ messages }) =>
      messages.some(({ content }) => content !== null && unsafeText(content)),
  });
