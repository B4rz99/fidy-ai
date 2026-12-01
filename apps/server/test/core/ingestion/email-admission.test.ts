import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import { EmailAdmission, decideEmailAdmission } from "~/core/ingestion/operations";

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
