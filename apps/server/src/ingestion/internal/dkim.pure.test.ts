import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import type { DkimVerification } from "~/ingestion/model.pure";
import {
  type SignedMessage,
  parseDkimPublicKey,
  parseTagList,
  readSignedMessage,
} from "./dkim.pure";

const bodyHash = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

type SignatureTagEntry = readonly [string, Option.Option<string>];

const tag = (name: string, value: string): SignatureTagEntry => [name, Option.some(value)];

const omittedTag = (name: string): SignatureTagEntry => [name, Option.none()];

const signatureDefaults: ReadonlyArray<readonly [string, string]> = [
  ["v", "1"],
  ["a", "rsa-sha256"],
  ["c", "relaxed/relaxed"],
  ["d", "example.com"],
  ["s", "sel"],
  ["h", "from:subject"],
  ["bh", bodyHash],
  ["b", "AQID"],
];

const signatureTags = (...overrides: ReadonlyArray<SignatureTagEntry>): string => {
  const entries = new Map<string, Option.Option<string>>();

  for (const [name, value] of signatureDefaults) entries.set(name, Option.some(value));

  for (const [name, value] of overrides) entries.set(name, value);

  return [...entries.entries()]
    .flatMap(([name, value]) => (Option.isSome(value) ? [`${name}=${value.value}`] : []))
    .join("; ");
};

const signedRaw = (
  tags: string = signatureTags(),
  headers: ReadonlyArray<string> = ["From: Sender <sender@example.com>", "Subject: Hola"],
  body: string = "Cuerpo"
): Uint8Array =>
  new TextEncoder().encode(
    [`DKIM-Signature: ${tags}`, ...headers].join("\r\n") + "\r\n\r\n" + body
  );

const readMessage = (
  raw: Uint8Array,
  addressOf: (value: string) => Option.Option<string> = (): Option.Option<string> => Option.none()
): SignedMessage => {
  const parsed = readSignedMessage({ raw, addressOf });

  if (Option.isNone(parsed)) throw new Error("Expected the message to parse");

  return parsed.value;
};

const verificationsOf = (
  raw: Uint8Array,
  domain: string = "example.com",
  now: number = 0
): ReadonlyArray<DkimVerification> => readMessage(raw).verifications(domain, now);

const onlyVerification = (
  raw: Uint8Array,
  domain: string = "example.com",
  now: number = 0
): DkimVerification => {
  const found = verificationsOf(raw, domain, now);
  expect(found).toHaveLength(1);
  const verification = found[0];

  if (verification === undefined) throw new Error("Expected one verification");

  return verification;
};

const bytesOf = (text: string): ReadonlyArray<number> => Array.from(new TextEncoder().encode(text));

it("parses semicolon-separated tag lists and rejects missing or duplicate tags", () => {
  const tags = Option.getOrThrow(parseTagList(" v = 1 ; a=rsa-sha256 ; q=dns/txt ; "));

  expect(tags.get("v")).toEqual(Option.some("1"));
  expect(tags.get("a")).toEqual(Option.some("rsa-sha256"));
  expect(tags.get("missing")).toEqual(Option.none());
  expect(tags.has("q")).toBe(true);
  expect(tags.has("missing")).toBe(false);

  const empty = Option.getOrThrow(parseTagList("   "));
  expect(empty.has("v")).toBe(false);

  for (const value of ["v=1; v=2", "v=1; broken", ":1"]) {
    expect(parseTagList(value)).toEqual(Option.none());
  }
});

it("produces canonical verification facts for a relaxed/relaxed signature", () => {
  const tags = signatureTags(tag("s", "Sel"));

  const raw = signedRaw(
    tags,
    ["From: Sender <sender@example.com>", "Subject: Hola   mundo"],
    "Cuerpo \t uno  \r\nlinea dos  \r\n\r\n"
  );

  const verification = onlyVerification(raw);

  expect(verification.domain).toBe("example.com");
  expect(verification.selector).toBe("sel");
  expect(Array.from(verification.signature)).toEqual([1, 2, 3]);
  expect(Array.from(verification.bodyHash)).toEqual(Array(32).fill(0));
  expect(Array.from(verification.signedData)).toEqual(
    bytesOf(
      `from:Sender <sender@example.com>\r\nsubject:Hola mundo\r\n` +
        `dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=Sel; h=from:subject; bh=${bodyHash}; b=`
    )
  );
  expect(Array.from(verification.canonicalBody)).toEqual(bytesOf("Cuerpo uno\r\nlinea dos\r\n"));
});

it("canonicalizes headers and bodies for every named canonicalization pair", () => {
  const simpleFrom = "From:  Sender   <sender@example.com>  ";
  const simpleSubject = "Subject:  Hola   mundo  ";
  const relaxedFrom = "from:Sender <sender@example.com>";
  const relaxedSubject = "subject:Hola mundo";
  const simpleBody = "Linea  uno \t fin  \r\nLinea dos \r\n";
  const relaxedBody = "Linea uno fin\r\nLinea dos\r\n";
  const body = "Linea  uno \t fin  \r\nLinea dos \r\n\r\n";

  const cases: ReadonlyArray<
    Readonly<{ method: string; header: "simple" | "relaxed"; body: "simple" | "relaxed" }>
  > = [
    { method: "simple", header: "simple", body: "simple" },
    { method: "relaxed", header: "relaxed", body: "simple" },
    { method: "simple/simple", header: "simple", body: "simple" },
    { method: "simple/relaxed", header: "simple", body: "relaxed" },
    { method: "relaxed/simple", header: "relaxed", body: "simple" },
    { method: "relaxed/relaxed", header: "relaxed", body: "relaxed" },
  ];

  for (const { method, header, body: bodyMethod } of cases) {
    const tags = signatureTags(tag("c", method));
    const raw = signedRaw(tags, [simpleFrom, simpleSubject], body);
    const expectedFrom = header === "simple" ? simpleFrom : relaxedFrom;
    const expectedSubject = header === "simple" ? simpleSubject : relaxedSubject;

    const expectedSignature =
      header === "simple"
        ? `DKIM-Signature: v=1; a=rsa-sha256; c=${method}; d=example.com; s=sel; h=from:subject; bh=${bodyHash}; b=`
        : `dkim-signature:v=1; a=rsa-sha256; c=${method}; d=example.com; s=sel; h=from:subject; bh=${bodyHash}; b=`;

    const verification = onlyVerification(raw);

    expect(Array.from(verification.signedData)).toEqual(
      bytesOf([expectedFrom, expectedSubject, expectedSignature].join("\r\n"))
    );
    expect(Array.from(verification.canonicalBody)).toEqual(
      bytesOf(bodyMethod === "simple" ? simpleBody : relaxedBody)
    );
  }
});

it("canonicalizes an empty body as an empty relaxed value and one newline for simple", () => {
  const relaxed = onlyVerification(
    signedRaw(signatureTags(tag("c", "relaxed/relaxed")), undefined, "")
  );

  const simple = onlyVerification(
    signedRaw(signatureTags(tag("c", "simple/simple")), undefined, "")
  );

  expect(Array.from(relaxed.canonicalBody)).toEqual([]);
  expect(Array.from(simple.canonicalBody)).toEqual(bytesOf("\r\n"));
});

it("keeps every line break before the last content line of a large body", () => {
  const breaks = "\r\n".repeat(250_000);

  for (const method of ["simple/simple", "relaxed/relaxed"]) {
    const verification = onlyVerification(
      signedRaw(signatureTags(tag("c", method)), undefined, `${breaks}x${breaks}`)
    );

    expect(new TextDecoder().decode(verification.canonicalBody) === `${breaks}x\r\n`).toBe(true);
  }
});

it("defaults signatures without a c tag to simple header and body canonicalization", () => {
  const simpleFrom = "From:  Sender   <sender@example.com>  ";
  const simpleSubject = "Subject:  Hola   mundo  ";
  const body = "Linea  uno \t fin  \r\nLinea dos \r\n\r\n";

  const verification = onlyVerification(
    signedRaw(signatureTags(omittedTag("c")), [simpleFrom, simpleSubject], body)
  );

  expect(Array.from(verification.signedData)).toEqual(
    bytesOf(
      [
        simpleFrom,
        simpleSubject,
        `DKIM-Signature: v=1; a=rsa-sha256; d=example.com; s=sel; h=from:subject; bh=${bodyHash}; b=`,
      ].join("\r\n")
    )
  );
  expect(Array.from(verification.canonicalBody)).toEqual(
    bytesOf("Linea  uno \t fin  \r\nLinea dos \r\n")
  );
});

it("verifies a message whose body crosses the binary decoding chunk boundary", () => {
  const body = "x".repeat(9000);
  const verification = onlyVerification(signedRaw(signatureTags(), undefined, body));

  expect(Array.from(verification.canonicalBody)).toEqual(bytesOf(body + "\r\n"));
});

it("rejects signatures with unacceptable tags, identities, expiry or selectors", () => {
  const rawWith = (...overrides: ReadonlyArray<SignatureTagEntry>): Uint8Array =>
    signedRaw(signatureTags(...overrides));

  expect(verificationsOf(rawWith(tag("v", "2")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("a", "rsa-sha1")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("d", "other.com")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("l", "10")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("q", "other")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("q", "dns/txt")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("h", "subject")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("bh", "AAAA")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("b", "")))).toEqual([]);

  expect(verificationsOf(rawWith(tag("d", "EXAMPLE.COM")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "a")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "ab")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "abc")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "sel.2026")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "a".repeat(63))))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "a".repeat(64))))).toEqual([]);
  expect(verificationsOf(rawWith(tag("s", "!bad")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("s", "abc!")))).toEqual([]);

  const selector128 = `${"a".repeat(40)}.${"b".repeat(40)}.${"c".repeat(46)}`;
  const selector129 = `${"a".repeat(40)}.${"b".repeat(40)}.${"c".repeat(47)}`;
  expect(verificationsOf(rawWith(tag("s", selector128)))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", selector129)))).toEqual([]);

  expect(verificationsOf(rawWith(tag("i", "user@example.com")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("i", "@example.com")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("i", "user@Sub.Example.Com")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("s", "sel.a")))).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("i", "user@evil.com")))).toEqual([]);
  expect(verificationsOf(rawWith(tag("i", "user@notexample.com")))).toEqual([]);

  const now = 10_000;
  expect(verificationsOf(rawWith(tag("x", "20")), "example.com", now)).toHaveLength(1);
  expect(verificationsOf(rawWith(tag("x", "10")), "example.com", now)).toEqual([]);
  expect(verificationsOf(rawWith(tag("x", "9")), "example.com", now)).toEqual([]);
  expect(verificationsOf(rawWith(tag("x", "+20")), "example.com", now)).toEqual([]);
  expect(verificationsOf(rawWith(tag("x", "2e1")), "example.com", now)).toEqual([]);
  expect(verificationsOf(rawWith(tag("x", "Infinity")), "example.com", now)).toEqual([]);
  expect(verificationsOf(rawWith(), "example.com", now)).toHaveLength(1);
});

it("selects signed headers in h-tag order, handles duplicates and ignores absent names", () => {
  const tags = signatureTags(tag("h", "from:subject:subject:absent"));

  const raw = signedRaw(
    tags,
    ["From: Sender <sender@example.com>", "Subject: first", "Subject: last", "X-Other: ignored"],
    "Cuerpo"
  );

  const verification = onlyVerification(raw);
  const signed = new TextDecoder().decode(verification.signedData);

  expect(signed).toContain("from:Sender <sender@example.com>\r\n");
  expect(signed).toContain("subject:last\r\nsubject:first\r\n");
  expect(signed).not.toContain("first\r\nsubject:last");
  expect(signed).not.toContain("x-other");

  const spaced = onlyVerification(signedRaw(signatureTags(tag("h", " FROM : SUBJECT "))));
  expect(new TextDecoder().decode(spaced.signedData)).toContain(
    "from:Sender <sender@example.com>\r\nsubject:Hola\r\n"
  );
});

it("selects every occurrence of a header repeated thousands of times", () => {
  const values = Array.from({ length: 60_000 }, (_, index) => `x:${index}`);
  const names = ["from", ...values.map(() => "x")].join(":");

  const verification = onlyVerification(
    signedRaw(signatureTags(tag("h", names)), ["From: Sender <sender@example.com>", ...values])
  );

  const signed = new TextDecoder().decode(verification.signedData).split("\r\n");
  expect(signed.slice(1, -1).join() === values.toReversed().join()).toBe(true);
});

it("unfolds folded header values before reading the From mailbox", () => {
  const raw = new TextEncoder().encode(
    "From: Sender\r\n <sender@example.com>\r\nSubject: x\r\n\r\nbody"
  );

  const parsed = readSignedMessage({
    raw,
    addressOf: (value: string): Option.Option<string> => Option.some(value),
  });

  expect(Option.isSome(parsed) ? parsed.value.from : Option.none()).toEqual(
    Option.some(" Sender <sender@example.com>")
  );
});

it("rejects malformed header fields and normalizes bare LF line endings", () => {
  for (const text of ["From: sender@example.com\r\nMalformed\r\n\r\nbody", ": value\r\n\r\nbody"]) {
    expect(
      readSignedMessage({
        raw: new TextEncoder().encode(text),
        addressOf: (value: string): Option.Option<string> => Option.some(value),
      })
    ).toEqual(Option.none());
  }

  const singleName = readSignedMessage({
    raw: new TextEncoder().encode("A: value\r\nFrom: sender@example.com\r\n\r\nbody"),
    addressOf: (value: string): Option.Option<string> => Option.some(value),
  });

  expect(Option.isSome(singleName)).toBe(true);

  const spacedName = readSignedMessage({
    raw: new TextEncoder().encode("From : sender@example.com\r\n\r\nbody"),
    addressOf: (value: string): Option.Option<string> => Option.some(value),
  });

  expect(Option.isSome(spacedName) ? spacedName.value.from : Option.none()).toEqual(
    Option.some(" sender@example.com")
  );

  const bareLf = readSignedMessage({
    raw: new TextEncoder().encode("From: sender@example.com\nSubject: x\n\nbody"),
    addressOf: (value: string): Option.Option<string> => Option.some(value),
  });

  expect(Option.isSome(bareLf) ? bareLf.value.from : Option.none()).toEqual(
    Option.some(" sender@example.com")
  );
});

it("keeps header-only messages whole and treats a missing separator as an empty body", () => {
  const headerOnly = readSignedMessage({
    raw: new TextEncoder().encode("Subject: x\r\nFrom: sender@example.com"),
    addressOf: (value: string): Option.Option<string> => Option.some(value),
  });

  expect(Option.isSome(headerOnly) ? headerOnly.value.from : Option.none()).toEqual(
    Option.some(" sender@example.com")
  );

  const tags = signatureTags(tag("c", "relaxed/relaxed"));

  const withoutSeparator = new TextEncoder().encode(
    [`DKIM-Signature: ${tags}`, "From: Sender <sender@example.com>", "Subject: Hola"].join("\r\n")
  );

  const verification = onlyVerification(withoutSeparator);
  expect(Array.from(verification.canonicalBody)).toEqual([]);
});

it("reads a From header only when exactly one exists", () => {
  const addressOf = (value: string): Option.Option<string> => Option.some(value);

  const none = readSignedMessage({
    raw: new TextEncoder().encode("Subject: x\r\n\r\nbody"),
    addressOf,
  });

  expect(Option.isSome(none) ? none.value.from : Option.some("unexpected")).toEqual(Option.none());

  const duplicate = readSignedMessage({
    raw: new TextEncoder().encode("From: a@example.com\r\nFrom: b@example.com\r\n\r\nbody"),
    addressOf,
  });

  expect(Option.isSome(duplicate) ? duplicate.value.from : Option.some("unexpected")).toEqual(
    Option.none()
  );
});

it("bounds signature fields and verifications and ignores non-signature headers", () => {
  const tags = signatureTags();

  const fourSignatures = new TextEncoder().encode(
    [
      `DKIM-Signature: ${tags}`,
      `DKIM-Signature: ${tags}`,
      `DKIM-Signature: ${tags}`,
      `DKIM-Signature: ${tags}`,
      "From: Sender <sender@example.com>",
      "Subject: Hola",
    ].join("\r\n") + "\r\n\r\nCuerpo"
  );

  expect(verificationsOf(fourSignatures)).toHaveLength(3);

  const invalidTags = signatureTags(tag("v", "2"));

  const sixteenInvalid = new TextEncoder().encode(
    [
      ...Array.from({ length: 16 }, () => `DKIM-Signature: ${invalidTags}`),
      `DKIM-Signature: ${tags}`,
      "From: Sender <sender@example.com>",
      "Subject: Hola",
    ].join("\r\n") + "\r\n\r\nCuerpo"
  );

  expect(verificationsOf(sixteenInvalid)).toEqual([]);

  const extraHeader = new TextEncoder().encode(
    [
      `DKIM-Signature: ${tags}`,
      `X-Signature: ${tags}`,
      "From: Sender <sender@example.com>",
      "Subject: Hola",
    ].join("\r\n") + "\r\n\r\nCuerpo"
  );

  expect(verificationsOf(extraHeader)).toHaveLength(1);
});

it("removes only the b tag value from the signed signature header", () => {
  const fromCanonical = "from:Sender <sender@example.com>";
  const bodyCanonical = "subject:Hola";
  const suffix = `dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=sel; h=from:subject; bh=${bodyHash}; b=`;

  const doubleSpace = signedRaw(signatureTags().replace("; b=", ";  b="), [
    "From: Sender <sender@example.com>",
    "Subject: Hola",
  ]);

  expect(Array.from(onlyVerification(doubleSpace).signedData)).toEqual(
    bytesOf([fromCanonical, bodyCanonical, suffix].join("\r\n"))
  );

  const noSpace = signedRaw(signatureTags().replace("; b=", ";b="), [
    "From: Sender <sender@example.com>",
    "Subject: Hola",
  ]);

  expect(Array.from(onlyVerification(noSpace).signedData)).toEqual(
    bytesOf(
      [
        fromCanonical,
        bodyCanonical,
        `dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=sel; h=from:subject; bh=${bodyHash};b=`,
      ].join("\r\n")
    )
  );

  const firstTag = signedRaw(
    `b=AQID; v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=sel; h=from:subject; bh=${bodyHash}`,
    ["From: Sender <sender@example.com>", "Subject: Hola"]
  );

  expect(Array.from(onlyVerification(firstTag).signedData)).toEqual(
    bytesOf(
      [
        fromCanonical,
        bodyCanonical,
        `dkim-signature:b=; v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=sel; h=from:subject; bh=${bodyHash}`,
      ].join("\r\n")
    )
  );

  const spacedEquals = signedRaw(signatureTags().replace("; b=", "; b ="), [
    "From: Sender <sender@example.com>",
    "Subject: Hola",
  ]);

  expect(Array.from(onlyVerification(spacedEquals).signedData)).toEqual(
    bytesOf(
      [
        fromCanonical,
        bodyCanonical,
        `dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=sel; h=from:subject; bh=${bodyHash}; b =`,
      ].join("\r\n")
    )
  );
});

it("parses usable DKIM public keys and rejects unusable records", () => {
  expect(parseDkimPublicKey("p=AQID")).toEqual(Option.some(Uint8Array.from([1, 2, 3])));
  expect(parseDkimPublicKey("v=DKIM1; k=rsa; p=AQID")).toEqual(
    Option.some(Uint8Array.from([1, 2, 3]))
  );
  expect(parseDkimPublicKey("  v=DKIM1; p=AQID")).toEqual(Option.some(Uint8Array.from([1, 2, 3])));

  for (const record of [
    "v=DKIM1; h=sha1:sha256; p=AQID",
    "v=DKIM1; h=SHA256; p=AQID",
    "v=DKIM1; h=sha1: sha256 ; p=AQID",
    "v=DKIM1; h=*; p=AQID",
    "v=DKIM1; s=email:policyd; p=AQID",
    "v=DKIM1; s=*; p=AQID",
    "v=DKIM1; t=n; p=AQID",
    "v=DKIM1; k=rsa; p=AQID",
  ]) {
    expect(parseDkimPublicKey(record)).toEqual(Option.some(Uint8Array.from([1, 2, 3])));
  }

  for (const record of [
    "v=DKIM2; p=AQID",
    "k=rsa; v=DKIM1; p=AQID",
    "v=DKIM1; k=ed25519; p=AQID",
    "v=DKIM1; h=sha1; p=AQID",
    "v=DKIM1; s=other; p=AQID",
    "v=DKIM1; t=y; p=AQID",
    "v=DKIM1; t=y:n; p=AQID",
    "v=DKIM1; t=y :n; p=AQID",
    "v=DKIM1; p=",
    "v=DKIM1; p=***",
    "v=DKIM1",
    "v=DKIM1; broken; p=AQID",
  ]) {
    expect(parseDkimPublicKey(record)).toEqual(Option.none());
  }
});
