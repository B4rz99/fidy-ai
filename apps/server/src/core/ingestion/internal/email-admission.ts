import { Array as Arr, Option } from "effect";
import {
  type ConfirmationUrl,
  type SupportedSender,
  supportedSenders,
} from "~/core/ingestion/contract";

const forwardMarker =
  /^(?:-{2,}\s*(?:forwarded message|mensaje reenviado|original message|mensaje original)\s*-{2,}|begin forwarded message:|inicio del mensaje reenviado:|_{10,})$/iu;

const senderField = /^(?:from|de)\s*:\s*(.+)$/iu;

const bracketedAddress = /<([^\s<>]+@[^\s<>]+)>/u;

const bareAddress = /([^\s<>"']+@[^\s<>"']+)/u;

const quotePrefix = /^[\s>*]+/u;

const headerLines = 8;

const captured = (pattern: Readonly<RegExp>, value: string): Option.Option<string> =>
  Option.fromNullishOr(pattern.exec(value)?.[1]);

const fieldAddress = (value: string): Option.Option<string> =>
  Option.orElse(captured(bracketedAddress, value), () => captured(bareAddress, value));

const mailboxToken = /"(?:[^"\\]|\\.)*"|\((?:[^()\\]|\\.)*\)|<[^<>]*>|[,;:]|[^\s"()<>,;:]+|\s+/gu;

const addrSpec =
  /^[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)*$/iu;

const meaningful = (token: string): boolean => token.trim().length > 0 && !token.startsWith("(");

const separator = /^[,;:]$/u;

const singleAddress = (words: ReadonlyArray<string>): Option.Option<string> =>
  Option.filter(Arr.head(words), (word) => words.length === 1 && addrSpec.test(word));

const angleAddress = (words: ReadonlyArray<string>): Option.Option<string> =>
  Option.filter(
    Option.map(
      Option.filter(Arr.last(words), (word) => word.startsWith("<")),
      (word) => word.slice(1, -1)
    ),
    (address) =>
      addrSpec.test(address) &&
      words.slice(0, -1).every((word) => word.startsWith('"') || !/[<@]/u.test(word))
  );

const mailboxIn = (words: ReadonlyArray<string>): Option.Option<string> => {
  const angles = words.filter((word) => word.startsWith("<")).length;

  if (words.some((word) => separator.test(word)) || angles > 1) return Option.none();

  return angles === 0 ? singleAddress(words) : angleAddress(words);
};

export const findMailboxAddress = (value: string): Option.Option<string> =>
  Option.flatMap(
    Option.filter(
      Option.fromNullishOr(value.match(mailboxToken)),
      (tokens: ReadonlyArray<string>) => tokens.join("") === value
    ),
    (tokens: ReadonlyArray<string>) => mailboxIn(tokens.filter(meaningful))
  );

const contentLines = (text: string): ReadonlyArray<string> =>
  text
    .split(/\r?\n/u)
    .map((line) => line.replace(quotePrefix, "").trim())
    .filter((line) => line.length > 0);

const quotedSenderIn = (text: string): Option.Option<string> => {
  const lines = contentLines(text);
  const marker = lines.findIndex((line) => forwardMarker.test(line));
  const header = marker < 0 ? [] : lines.slice(marker + 1, marker + 1 + headerLines);

  return Option.flatMap(
    Arr.findFirst(header, (line) => captured(senderField, line)),
    fieldAddress
  );
};

const htmlLines = (html: string): string =>
  html
    .replaceAll(/<br\s*\/?>|<\/(?:div|p|tr|li|blockquote)>/giu, "\n")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/&lt;/giu, "<")
    .replaceAll(/&gt;/giu, ">")
    .replaceAll(/&quot;/giu, '"')
    .replaceAll(/&#0*64;|&#x0*40;/giu, "@")
    .replaceAll(/&nbsp;/giu, " ")
    .replaceAll(/&amp;/giu, "&");

export const findSupportedSender = (address: string): Option.Option<SupportedSender> =>
  Arr.findFirst(supportedSenders, (sender) => sender.toLowerCase() === address.toLowerCase());

export const findQuotedSender = (
  email: Readonly<{ text: Option.Option<string>; html: Option.Option<string> }>
): Option.Option<string> =>
  Option.orElse(Option.flatMap(email.text, quotedSenderIn), () =>
    Option.flatMap(email.html, (html) => quotedSenderIn(htmlLines(html)))
  );

const confirmationLink = /https:\/\/(?:mail-settings|mail)\.google\.com\/mail\/vf-[^\s"'<>]+/giu;

const gmailConfirmationHosts: ReadonlySet<string> = new Set([
  "mail-settings.google.com",
  "mail.google.com",
]);

export const isGmailConfirmation = (url: ConfirmationUrl): boolean =>
  url.protocol === "https:" &&
  gmailConfirmationHosts.has(url.hostname) &&
  [url.username, url.password, url.port, url.hash].every((part) => part.length === 0) &&
  url.pathname.startsWith("/mail/vf-");

const confirmationUrl = (candidate: string): Option.Option<URL> =>
  Option.filter(
    Option.liftThrowable((value: string) => new URL(value))(candidate),
    isGmailConfirmation
  );

const confirmationIn = (content: string): Option.Option<URL> => {
  const links = new Set(content.match(confirmationLink));

  return links.size === 1 ? Option.flatMap(Arr.head([...links]), confirmationUrl) : Option.none();
};

export const findGmailConfirmation = (
  email: Readonly<{ text: Option.Option<string>; html: Option.Option<string> }>
): Option.Option<URL> =>
  Option.orElse(Option.flatMap(email.text, confirmationIn), () =>
    Option.flatMap(email.html, (html) => confirmationIn(html.replaceAll(/&amp;/giu, "&")))
  );
