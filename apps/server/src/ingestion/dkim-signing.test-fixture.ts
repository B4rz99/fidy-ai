import { native } from "../../cloudflare/user-store.test-fixture";
import { Effect } from "effect";

export type DkimKey = Readonly<{ privateKey: CryptoKey; record: string }>;

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

export const generateDkimKey = Effect.fn(function* () {
  const pair = yield* native(() =>
    crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"]
    )
  );

  const spki = new Uint8Array(yield* native(() => crypto.subtle.exportKey("spki", pair.publicKey)));

  return { privateKey: pair.privateKey, record: "v=DKIM1; k=rsa; p=" + spki.toBase64() };
});

const relaxedHeader = (field: string): string => {
  const colon = field.indexOf(":");

  const value = field
    .slice(colon + 1)
    .replaceAll(/\r\n(?=[ \t])/gu, "")
    .replaceAll(/[ \t]+/gu, " ")
    .trim();

  return field.slice(0, colon).trim().toLowerCase() + ":" + value;
};

const relaxedBody = (body: string): string => {
  const lines = body
    .split("\r\n")
    .map((line) => line.replaceAll(/[ \t]+/gu, " ").replace(/ $/u, ""))
    .join("\r\n")
    .replace(/(?:\r\n)+$/u, "");

  return lines.length === 0 ? "" : lines + "\r\n";
};

const headerFields = (block: string): ReadonlyArray<string> =>
  block.split(/\r\n(?![ \t])/u).filter((field) => field.length > 0);

const signWithTags = Effect.fn(function* (
  message: string,
  signer: Readonly<{
    key: DkimKey;
    domain: string;
    selector: string;
    headers: ReadonlyArray<string>;
    extraTags: ReadonlyArray<readonly [string, string]>;
  }>
) {
  const split = message.indexOf("\r\n\r\n");
  const fields = headerFields(message.slice(0, split));
  const encoder = new TextEncoder();

  const bodyHash = new Uint8Array(
    yield* native(() =>
      crypto.subtle.digest("SHA-256", encoder.encode(relaxedBody(message.slice(split + 4))))
    )
  );

  const extra = signer.extraTags.map(([name, value]) => `; ${name}=${value}`).join("");
  const unsigned = ` v=1; a=rsa-sha256; c=relaxed/relaxed; d=${signer.domain}; s=${signer.selector}; h=${signer.headers.join(":")}${extra}; bh=${bodyHash.toBase64()}; b=`;

  const signed = [
    ...signer.headers.flatMap((name) => {
      const field = fields.findLast((candidate) => candidate.toLowerCase().startsWith(name + ":"));

      return field === undefined ? [] : [relaxedHeader(field) + "\r\n"];
    }),
    relaxedHeader("DKIM-Signature:" + unsigned),
  ].join("");

  const signature = new Uint8Array(
    yield* native(() =>
      crypto.subtle.sign(algorithm, signer.key.privateKey, encoder.encode(signed))
    )
  );

  return "DKIM-Signature:" + unsigned + signature.toBase64() + "\r\n" + message;
});

export const signDkim = Effect.fn(function* (
  message: string,
  signer: Omit<Parameters<typeof signWithTags>[1], "extraTags">
) {
  return yield* signWithTags(message, { ...signer, extraTags: [] });
});

export const signDkimWithTags = Effect.fn(function* (
  message: string,
  signer: Parameters<typeof signWithTags>[1]
) {
  return yield* signWithTags(message, signer);
});
