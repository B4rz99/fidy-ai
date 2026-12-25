import { Array as Arr, Option, Result } from "effect";
import { Base64 } from "effect/encoding";
import type { ByteView, DkimVerification } from "~/ingestion/model.pure";

type PendingVerification = Readonly<{ complete: () => DkimVerification }>;

type Sized = Readonly<{ length: number }>;

export type TagList = Readonly<{
  get: (name: string) => Option.Option<string>;
  has: (name: string) => boolean;
}>;

type HeaderField = Readonly<{ name: string; raw: string; value: string }>;

type Message = Readonly<{ fields: ReadonlyArray<HeaderField>; body: string }>;

type Canonicalization = "simple" | "relaxed";

const maximumSignatures = 3;

const maximumSignatureFields = 16;

const sha256Bytes = 32;

const millisecondsPerSecond = 1000;

const selectorPattern =
  /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/iu;

const maximumSelectorCharacters = 128;

const byteChunk = 8192;

const binaryText = (bytes: ByteView): string =>
  Arr.makeBy(Math.ceil(bytes.length / byteChunk), (index) =>
    String.fromCharCode(...bytes.subarray(index * byteChunk, (index + 1) * byteChunk))
  ).join("");

const binaryBytes = (text: string): Uint8Array => {
  const bytes = new Uint8Array(text.length);

  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);

  return bytes;
};

const unfold = (value: string): string => value.replaceAll(/\r\n(?=[ \t])/gu, "");

const parseField = (raw: string): Option.Option<HeaderField> => {
  const colon = raw.indexOf(":");

  return colon < 1
    ? Option.none()
    : Option.some({
        name: raw.slice(0, colon).trim().toLowerCase(),
        raw,
        value: raw.slice(colon + 1),
      });
};

const parseMessage = (raw: ByteView): Option.Option<Message> => {
  const text = binaryText(raw).replaceAll(/\r?\n/gu, "\r\n");
  const split = text.indexOf("\r\n\r\n");
  const block = split < 0 ? text : text.slice(0, split);
  const fields = Option.all(block.split(/\r\n(?![ \t])/u).map(parseField));

  return Option.map(fields, (parsed: ReadonlyArray<HeaderField>) => ({
    fields: parsed,
    body: split < 0 ? "" : text.slice(split + 4),
  }));
};

const relaxedHeader = (field: HeaderField): string =>
  field.name +
  ":" +
  unfold(field.value)
    .replaceAll(/[ \t]+/gu, " ")
    .trim();

const canonicalHeader = (field: HeaderField, method: Canonicalization): string =>
  method === "simple" ? field.raw : relaxedHeader(field);

const withoutTrailingBreaks = (text: string): string => {
  let end = text.length;

  while (end >= 2 && text.startsWith("\r\n", end - 2)) end -= 2;

  return text.slice(0, end);
};

const canonicalBody = (body: string, method: Canonicalization): string => {
  if (method === "simple") return withoutTrailingBreaks(body) + "\r\n";

  const lines = withoutTrailingBreaks(
    body.replaceAll(/[ \t]+/gu, " ").replaceAll(/ (?=\r\n|$)/gu, "")
  );

  return lines.length === 0 ? "" : lines + "\r\n";
};

export const parseTagList = (value: string): Option.Option<TagList> => {
  const tags = value
    .split(";")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
    .map((tag) => {
      const equals = tag.indexOf("=");

      return equals < 1
        ? Option.none()
        : Option.some([tag.slice(0, equals).trim(), tag.slice(equals + 1).trim()] as const);
    });

  return Option.flatMap(Option.all(tags), (entries: ReadonlyArray<readonly [string, string]>) => {
    const map = new Map(entries);

    return map.size === tags.length
      ? Option.some({
          get: (name: string) => Option.fromUndefinedOr(map.get(name)),
          has: (name: string) => map.has(name),
        })
      : Option.none();
  });
};

const base64 = (value: string): Option.Option<Uint8Array> =>
  Result.getSuccess(Base64.decode(value.replaceAll(/[ \t\r\n]/gu, "")));

const canonicalizationMethods = new Map<string, readonly [Canonicalization, Canonicalization]>([
  ["simple", ["simple", "simple"]],
  ["relaxed", ["relaxed", "simple"]],
  ["simple/simple", ["simple", "simple"]],
  ["simple/relaxed", ["simple", "relaxed"]],
  ["relaxed/simple", ["relaxed", "simple"]],
  ["relaxed/relaxed", ["relaxed", "relaxed"]],
]);

const canonicalizations = (
  value: Option.Option<string>
): Option.Option<readonly [Canonicalization, Canonicalization]> =>
  Option.match(value, {
    onNone: () => Option.some(["simple", "simple"] as const),
    onSome: (methods) => Option.fromUndefinedOr(canonicalizationMethods.get(methods)),
  });

const selectHeaders = (
  fields: ReadonlyArray<HeaderField>,
  names: ReadonlyArray<string>
): ReadonlyArray<HeaderField> => {
  const unused = Map.groupBy(fields, (field) => field.name);

  return names.flatMap((name) => Option.toArray(Option.fromUndefinedOr(unused.get(name)?.pop())));
};

const withoutSignatureValue = (field: HeaderField): HeaderField => {
  const value = field.value.replace(/(^|;)([ \t\r\n]*b[ \t\r\n]*=)[^;]*/u, "$1$2");

  return { ...field, value, raw: field.raw.slice(0, field.raw.indexOf(":") + 1) + value };
};

const identityAligned = (identity: Option.Option<string>, domain: string): boolean =>
  Option.match(identity, {
    onNone: () => true,
    onSome: (value) => {
      const host = value.slice(value.lastIndexOf("@") + 1).toLowerCase();

      return host === domain || host.endsWith("." + domain);
    },
  });

const tagIs = (tag: Option.Option<string>, expected: string): boolean =>
  Option.exists(tag, (value) => value === expected);

const absentOr = (tag: Option.Option<string>, expected: string): boolean =>
  Option.isNone(tag) || tagIs(tag, expected);

const tagAccepted = (tags: TagList, domain: string): boolean =>
  tagIs(tags.get("v"), "1") &&
  tagIs(tags.get("a"), "rsa-sha256") &&
  tagIs(
    Option.map(tags.get("d"), (value) => value.toLowerCase()),
    domain
  ) &&
  !tags.has("l") &&
  absentOr(tags.get("q"), "dns/txt");

const signsFrom = (signed: Option.Option<string>): boolean =>
  Option.exists(signed, (names) =>
    names.split(":").some((name) => name.trim().toLowerCase() === "from")
  );

const unexpired = (expiry: Option.Option<string>, now: number): boolean =>
  Option.match(expiry, {
    onNone: () => true,
    onSome: (value) => /^[0-9]{1,12}$/u.test(value) && Number(value) * millisecondsPerSecond > now,
  });

const acceptableSignature = (tags: TagList, domain: string, now: number): boolean =>
  tagAccepted(tags, domain) &&
  signsFrom(tags.get("h")) &&
  identityAligned(tags.get("i"), domain) &&
  unexpired(tags.get("x"), now);

const verificationFor = (
  message: Message,
  field: HeaderField,
  { domain, now }: Readonly<{ domain: string; now: number }>
): Option.Option<PendingVerification> =>
  Option.gen(function* () {
    const tags = yield* parseTagList(unfold(field.value));

    if (!acceptableSignature(tags, domain, now)) return yield* Option.none();
    const selector = yield* tags.get("s");

    if (selector.length > maximumSelectorCharacters || !selectorPattern.test(selector)) {
      return yield* Option.none();
    }

    const [headerMethod, bodyMethod] = yield* canonicalizations(tags.get("c"));

    const bodyHash = yield* tags.get("bh").pipe(
      Option.flatMap(base64),
      Option.filter((hash: Sized) => hash.length === sha256Bytes)
    );

    const signature = yield* tags.get("b").pipe(
      Option.flatMap(base64),
      Option.filter((bytes: Sized) => bytes.length > 0)
    );

    const names = yield* Option.map(tags.get("h"), (value) =>
      value.split(":").map((name) => name.trim().toLowerCase())
    );

    return {
      complete: (): DkimVerification => {
        const signedHeaders = selectHeaders(message.fields, names).map(
          (header) => canonicalHeader(header, headerMethod) + "\r\n"
        );

        return {
          domain,
          selector: selector.toLowerCase(),
          signedData: binaryBytes(
            signedHeaders.join("") + canonicalHeader(withoutSignatureValue(field), headerMethod)
          ),
          signature,
          bodyHash,
          canonicalBody: binaryBytes(canonicalBody(message.body, bodyMethod)),
        };
      },
    };
  });

export type SignedMessage = Readonly<{
  from: Option.Option<string>;
  verifications: (domain: string, now: number) => ReadonlyArray<DkimVerification>;
}>;

export const readSignedMessage = ({
  raw,
  addressOf,
}: Readonly<{
  raw: ByteView;
  addressOf: (value: string) => Option.Option<string>;
}>): Option.Option<SignedMessage> =>
  Option.map(parseMessage(raw), (message) => {
    const from = message.fields.filter((field) => field.name === "from");

    return {
      from:
        from.length === 1 && from[0] !== undefined
          ? addressOf(unfold(from[0].value))
          : Option.none(),
      verifications: (domain, now) =>
        message.fields
          .filter((field) => field.name === "dkim-signature")
          .slice(0, maximumSignatureFields)
          .flatMap((field) => Option.toArray(verificationFor(message, field, { domain, now })))
          .slice(0, maximumSignatures)
          .map((pending) => pending.complete()),
    };
  });

export const parseDkimPublicKey = (record: string): Option.Option<Uint8Array> =>
  Option.flatMap(parseTagList(record), (tags) => {
    const flags = tags.get("t");
    const hashes = tags.get("h");
    const services = tags.get("s");

    const listed = (value: string, wanted: string): boolean =>
      value.split(":").some((item) => [wanted, "*"].includes(item.trim().toLowerCase()));

    const usable =
      absentOr(tags.get("v"), "DKIM1") &&
      (Option.isNone(tags.get("v")) || record.trimStart().startsWith("v=")) &&
      absentOr(tags.get("k"), "rsa") &&
      Option.match(hashes, { onNone: () => true, onSome: (value) => listed(value, "sha256") }) &&
      Option.match(services, { onNone: () => true, onSome: (value) => listed(value, "email") }) &&
      !Option.exists(flags, (value) => value.split(":").some((flag) => flag.trim() === "y"));

    return usable
      ? tags.get("p").pipe(
          Option.flatMap(base64),
          Option.filter((key: Sized) => key.length > 0)
        )
      : Option.none();
  });
