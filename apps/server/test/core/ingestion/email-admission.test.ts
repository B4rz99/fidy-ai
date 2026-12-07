import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import { forwardingDomain, supportedSenders } from "~/core/ingestion/contract";
import {
  EmailAdmission,
  claimEmailAuthentication,
  decideEmailAdmission,
  emailForwardingSetupSteps,
  gmailForwardingFilterCriteria,
  gmailForwardingFilterRevision,
} from "~/core/ingestion/operations";

const textEmail = (text: string): Parameters<typeof decideEmailAdmission>[0] => ({
  text: Option.some(text),
  html: Option.none(),
  authenticated: Option.none(),
});

it("admits Spanish Gmail, Apple Mail and Outlook Manual forwards by their quoted supported sender", () => {
  expect(
    [
      "Mira\n\n---------- Mensaje reenviado ---------\nDe: BBVA <bbva@BBVANET.com.co>\nDate: lun, 12 ene 2026\n",
      'Inicio del mensaje reenviado:\n\nDe: "RappiCard" <noreply@rappicard.co>\nAsunto: Compra',
      "Get Outlook\n________________________________\n*From:* DAVIbankInforma@davibank.com\nSent: Monday",
      "> -----Original Message-----\n> From: noreply@rappicard.co\n",
    ].map((text) => decideEmailAdmission(textEmail(text)))
  ).toEqual([
    EmailAdmission.ManualForward({ sender: "BBVA@bbvanet.com.co" }),
    EmailAdmission.ManualForward({ sender: "noreply@rappicard.co" }),
    EmailAdmission.ManualForward({ sender: "DAVIbankInforma@davibank.com" }),
    EmailAdmission.ManualForward({ sender: "noreply@rappicard.co" }),
  ]);
});

it("reads the quoted sender from HTML when the plain part has no forward header", () => {
  expect(
    decideEmailAdmission({
      text: Option.some("Ver el mensaje en HTML"),
      html: Option.some(
        '<div class="gmail_attr">---------- Forwarded message ---------<br>From: <strong>BBVA</strong> <span>&lt;<a href="mailto:BBVA@bbvanet.com.co">BBVA&#64;bbvanet.com.co</a>&gt;</span><br>Date: Mon</div>'
      ),
      authenticated: Option.none(),
    })
  ).toEqual(EmailAdmission.ManualForward({ sender: "BBVA@bbvanet.com.co" }));
});

it("recognizes a Manual forward whose first quoted sender is unsupported and refuses mail without a forward header or quoted sender", () => {
  expect(
    [
      "---------- Forwarded message ---------\nFrom: Banco <alertas@banco.example>\n",
      "---------- Forwarded message ---------\nFrom: Banco <alertas@banco.example>\n\n---------- Forwarded message ---------\nFrom: noreply@rappicard.co\n",
      "From: noreply@rappicard.co\nCompra aprobada",
      "---------- Forwarded message ---------\nDate: Mon\nSubject: Compra\nTo: persona@example.com\n",
    ].map((text) => decideEmailAdmission(textEmail(text)))
  ).toEqual([
    EmailAdmission.UnsupportedManualForward(),
    EmailAdmission.UnsupportedManualForward(),
    EmailAdmission.Refused(),
    EmailAdmission.Refused(),
  ]);
});

it("reads a quoted sender with the same single-mailbox rule as a signed From header", () => {
  expect(
    [
      "---------- Forwarded message ---------\nFrom: Banco <BBVA@bbvanet.com.co>, Otro <alertas@banco.example>\n",
      "---------- Forwarded message ---------\nFrom: BBVA <BBVA@bbvanet.com.co> <alertas@banco.example>\n",
      "---------- Forwarded message ---------\nFrom: Aviso BBVA@bbvanet.com.co <alertas@banco.example>\n",
    ].map((text) => decideEmailAdmission(textEmail(text)))
  ).toEqual([EmailAdmission.Refused(), EmailAdmission.Refused(), EmailAdmission.Refused()]);
});

const googleSigned = (from: string): Uint8Array =>
  new TextEncoder().encode(
    [
      "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=google.com; s=20230601; h=from:to:subject; bh=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=; b=AAAA",
      "From: " + from,
      `To: persona@${forwardingDomain}`,
      "Subject: Confirmación",
      "",
      "Cuerpo",
      "",
    ].join("\r\n")
  );

const claimedSender = (from: string): Option.Option<string> =>
  Option.map(
    claimEmailAuthentication({ raw: googleSigned(from), now: 0 }),
    (claim) => claim.sender
  );

it("claims a signature only for the addr-spec of a From header with exactly one mailbox", () => {
  expect(claimedSender("Equipo de Gmail <forwarding-noreply@google.com>")).toEqual(
    Option.some("forwarding-noreply@google.com")
  );
  expect(
    [
      '"<forwarding-noreply@google.com> (via Google Docs)" <drive-shares-dm-noreply@google.com>',
      "forwarding-noreply@google.com, persona@attacker.example",
      "Gmail: forwarding-noreply@google.com;",
      "Equipo <forwarding-noreply@google.com> <persona@attacker.example>",
      "forwarding-noreply@google.com <persona@attacker.example>",
    ].map(claimedSender)
  ).toEqual([Option.none(), Option.none(), Option.none(), Option.none(), Option.none()]);
});

it("derives the Gmail filter criteria and revision from the supported senders", () => {
  expect(gmailForwardingFilterCriteria).toBe(
    "from:(BBVA@bbvanet.com.co OR DAVIbankInforma@davibank.com OR noreply@rappicard.co)"
  );
  expect(gmailForwardingFilterCriteria).toBe(`from:(${supportedSenders.join(" OR ")})`);
  expect(gmailForwardingFilterRevision).toMatch(/^senders-[0-9a-f]{8}$/u);
  expect(emailForwardingSetupSteps.map((step) => step.id)).toEqual([
    "add-forwarding-address",
    "await-verification",
    "create-filter",
  ]);
  expect(emailForwardingSetupSteps[2]?.instruction).toContain("Reenviarlo a");
});
