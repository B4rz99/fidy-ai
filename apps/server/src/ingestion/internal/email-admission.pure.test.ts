import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import {
  findGmailConfirmation,
  findQuotedSender,
  isGmailConfirmation,
  parseMailbox,
} from "./email-admission.pure";

const forward = "---------- Forwarded message ---------";

const email = (text: string): Parameters<typeof findQuotedSender>[0] => ({
  text: Option.some(text),
  html: Option.none(),
});

it("rejects malformed mailboxes and accepts dot-separated local parts and comments", () => {
  for (const value of [
    "a@b.co (",
    "..a@b.co",
    "a@b.co..",
    "a@b.co extra",
    "not-an-email",
    ", <a@b.co>",
  ]) {
    expect(parseMailbox(value)).toEqual(Option.none());
  }

  for (const [value, expected] of [
    ["a.bc@example.com", "a.bc@example.com"],
    ["a*b@example.com", "a*b@example.com"],
    ["(comentario) <a@b.co>", "a@b.co"],
    ["(comentario) a@b.co", "a@b.co"],
    ["  a@b.co  ", "a@b.co"],
  ] as const) {
    expect(parseMailbox(value)).toEqual(Option.some(expected));
  }
});

it("requires forward markers and sender fields to occupy whole trimmed lines", () => {
  expect(
    findQuotedSender(
      email("Nota: ---------- Forwarded message ---------\nFrom: noreply@rappicard.co")
    )
  ).toEqual(Option.none());
  expect(
    findQuotedSender(
      email("---------- Forwarded message --------- extra\nFrom: noreply@rappicard.co")
    )
  ).toEqual(Option.none());
  expect(findQuotedSender(email(`${forward}\nNota From: noreply@rappicard.co`))).toEqual(
    Option.none()
  );

  expect(findQuotedSender(email(`>>${forward}\n>>From: noreply@rappicard.co`))).toEqual(
    Option.some("noreply@rappicard.co")
  );
  expect(findQuotedSender(email(`${forward}   \nFrom: noreply@rappicard.co`))).toEqual(
    Option.some("noreply@rappicard.co")
  );
  expect(findQuotedSender(email(`${forward}\nFrom : noreply@rappicard.co`))).toEqual(
    Option.some("noreply@rappicard.co")
  );
  expect(findQuotedSender(email(`${forward}\nFrom:noreply@rappicard.co`))).toEqual(
    Option.some("noreply@rappicard.co")
  );
});

it("trims sender field decoration only at its boundaries and bounds the forward header", () => {
  expect(findQuotedSender(email(`${forward}\nFrom: a*b@example.com`))).toEqual(
    Option.some("a*b@example.com")
  );
  expect(findQuotedSender(email(`${forward}\nFrom: **noreply@rappicard.co`))).toEqual(
    Option.some("noreply@rappicard.co")
  );
  expect(findQuotedSender(email(`${forward}\nFrom: noreply@rappicard.co**`))).toEqual(
    Option.some("noreply@rappicard.co")
  );

  const subjectLines = Array.from({ length: 9 }, (_, index) => `Subject: ${index + 1}`).join("\n");
  expect(
    findQuotedSender(email(`${forward}\n${subjectLines}\nFrom: noreply@rappicard.co`))
  ).toEqual(Option.none());

  const lastHeaderLine = Array.from({ length: 6 }, (_, index) => `Subject: ${index + 1}`).join(
    "\n"
  );

  expect(
    findQuotedSender(email(`${forward}\n${lastHeaderLine}\nFrom: noreply@rappicard.co`))
  ).toEqual(Option.some("noreply@rappicard.co"));

  expect(
    findQuotedSender(email(`${forward}\n${"\n".repeat(10)}From: noreply@rappicard.co`))
  ).toEqual(Option.some("noreply@rappicard.co"));
  expect(findQuotedSender(email(`From: noreply@rappicard.co\n${forward}\nSubject: x`))).toEqual(
    Option.none()
  );
});

it("reads quoted senders from HTML line breaks and numeric entities", () => {
  expect(
    findQuotedSender({
      text: Option.none(),
      html: Option.some(`${forward}<br />From: BBVA &lt;BBVA@bbvanet.com.co&gt;`),
    })
  ).toEqual(Option.some("BBVA@bbvanet.com.co"));

  expect(
    findQuotedSender({
      text: Option.none(),
      html: Option.some(`${forward}<br>From: BBVA &lt;bbva&#x40;bbvanet.com.co&gt;`),
    })
  ).toEqual(Option.some("bbva@bbvanet.com.co"));
});

it("accepts only plain https Gmail confirmation URLs", () => {
  for (const value of [
    "https://mail.google.com/mail/vf-abc123",
    "https://mail-settings.google.com/mail/vf-abc123",
  ]) {
    expect(isGmailConfirmation(new URL(value))).toBe(true);
  }

  for (const value of [
    "http://mail.google.com/mail/vf-abc123",
    "https://evil.example/mail/vf-abc123",
    "https://mail.google.com/mail/other",
    "https://user@mail.google.com/mail/vf-abc123",
    "https://user:pass@mail.google.com/mail/vf-abc123",
    "https://mail.google.com:8443/mail/vf-abc123",
    "https://mail.google.com/mail/vf-abc123#frag",
  ]) {
    expect(isGmailConfirmation(new URL(value))).toBe(false);
  }
});

it("requires exactly one distinct confirmation link and decodes HTML ampersands", () => {
  expect(
    findGmailConfirmation({
      text: Option.some("https://mail.google.com/mail/vf-aaa https://mail.google.com/mail/vf-bbb"),
      html: Option.none(),
    })
  ).toEqual(Option.none());

  expect(
    findGmailConfirmation({
      text: Option.some("https://mail.google.com/mail/vf-aaa https://mail.google.com/mail/vf-aaa"),
      html: Option.none(),
    })
  ).toEqual(Option.some(new URL("https://mail.google.com/mail/vf-aaa")));

  expect(
    findGmailConfirmation({
      text: Option.none(),
      html: Option.some("https://mail.google.com/mail/vf-abc?a=1&amp;b=2"),
    })
  ).toEqual(Option.some(new URL("https://mail.google.com/mail/vf-abc?a=1&b=2")));
});

const quotedField = (field: string): Option.Option<string> =>
  findQuotedSender(email(`${forward}\nFrom:${field}`));

it.each([
  ["unclosed quotes", (): Option.Option<string> => parseMailbox('"\\'.repeat(50_000))],
  ["inner decoration", (): Option.Option<string> => quotedField(`a${"*".repeat(120_000)}b`)],
  ["leading space", (): Option.Option<string> => quotedField(`${" ".repeat(120_000)}a\rb`)],
] as const)("refuses a sender with a long run of %s without rescanning it", (_, read) => {
  expect(read()).toEqual(Option.none());
});

it("reads the quoted sender above a long run of unclosed tags without rescanning them", () => {
  const html = `${forward}<br>From: noreply@rappicard.co<br>${"<".repeat(200_000)}`;

  expect(findQuotedSender({ text: Option.none(), html: Option.some(html) })).toEqual(
    Option.some("noreply@rappicard.co")
  );
});
