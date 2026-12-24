import { Data, Effect, Option } from "effect";

export class ClipboardAccessFailed extends Data.TaggedError("ClipboardAccessFailed")<{}> {}

export type ClipboardReader = Readonly<{ readText: () => Promise<string> }>;

export type ClipboardWriter = Readonly<{ writeText: (text: string) => Promise<void> }>;

export type BrowserClipboard = ClipboardReader & ClipboardWriter;

export const readClipboardText = (
  clipboard: Option.Option<ClipboardReader>
): Effect.Effect<string, ClipboardAccessFailed> =>
  Option.match(clipboard, {
    onNone: () => Effect.fail(new ClipboardAccessFailed()),
    onSome: (available) =>
      Effect.tryPromise({
        try: () => available.readText(),
        catch: () => new ClipboardAccessFailed(),
      }),
  });
