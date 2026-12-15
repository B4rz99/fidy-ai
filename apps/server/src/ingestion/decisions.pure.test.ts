import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import { EmailAdmission, claimEmailAuthentication, decideEmailAdmission } from "./decisions.pure";
import { googleForwardingSender } from "./model.pure";

it("admits authenticated supported senders as automatic forwards and requires a Gmail confirmation link", () => {
  const email = (
    authenticated: Parameters<typeof decideEmailAdmission>[0]["authenticated"],
    text: Option.Option<string>
  ): Parameters<typeof decideEmailAdmission>[0] => ({
    text,
    html: Option.none(),
    authenticated,
  });

  expect(decideEmailAdmission(email(Option.some("BBVA@bbvanet.com.co"), Option.none()))).toEqual(
    EmailAdmission.AutomaticForward({ sender: "BBVA@bbvanet.com.co" })
  );

  expect(
    decideEmailAdmission(email(Option.some(googleForwardingSender), Option.some("Confirma aquí")))
  ).toEqual(EmailAdmission.Refused());

  expect(
    decideEmailAdmission(
      email(
        Option.some(googleForwardingSender),
        Option.some("https://mail.google.com/mail/vf-abc123")
      )
    )
  ).toEqual(
    EmailAdmission.GmailForwardingVerification({
      confirmation: new URL("https://mail.google.com/mail/vf-abc123"),
    })
  );
});

it("does not claim an authenticatable sender without a verifiable DKIM signature", () => {
  const raw = new TextEncoder().encode(
    "From: forwarding-noreply@google.com\r\nSubject: Sin firma\r\n\r\nCuerpo\r\n"
  );

  expect(claimEmailAuthentication({ raw, now: 0 })).toEqual(Option.none());
});
