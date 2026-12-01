import { expect, it } from "@effect/vitest";
import { Data, Effect } from "effect";
import { whatsappConnectDisclosure, whatsappSignupDisclosure } from "~/shell/consent/operations";

class PolicyFixtureUnavailable extends Data.TaggedError("PolicyFixtureUnavailable")<{}> {}

const sha256 = (content: string | Uint8Array): string =>
  new Bun.CryptoHasher("sha256").update(content).digest("hex");

it.effect("pins the web-owned policy metadata the signup disclosure cites", () =>
  Effect.gen(function* () {
    const disclosure = whatsappSignupDisclosure();

    const policy = yield* Effect.tryPromise({
      try: () =>
        Bun.file(new URL("../../../../site/src/assets/policy.html", import.meta.url)).bytes(),
      catch: () => new PolicyFixtureUnavailable(),
    });

    expect(sha256(policy)).toBe(disclosure.policy.contentSha256);
  })
);

it("uses the canonical stable policy URL and complete Colombia-first facts", () => {
  const disclosure = whatsappSignupDisclosure();

  expect(disclosure.policy.publicUrl).toBe("https://app.fidyapp.com/politica");
  expect(disclosure.serviceMarket).toBe("CO");
  expect(disclosure.locale).toBe("es-CO");
  expect(disclosure.purposes.length).toBeGreaterThan(0);
  expect(disclosure.dataCategories.length).toBeGreaterThan(0);
  expect(disclosure.duration.length).toBeGreaterThan(0);
  expect(disclosure.revocationMethod).toContain("obarboza@fidyapp.com");
});

it("pins the exact WhatsApp signup disclosure within one reply-button body", () => {
  const disclosure = whatsappSignupDisclosure();

  expect(sha256(disclosure.text)).toBe(disclosure.contentSha256);
  expect(disclosure.text.length).toBeLessThanOrEqual(1024);
  expect(disclosure.text).toContain(disclosure.policy.publicUrl);
  expect(disclosure.text).toContain("90 días");
});

it("pins a separate WhatsApp connection disclosure that differs from signup only in its action lines", () => {
  const signup = whatsappSignupDisclosure();
  const connection = whatsappConnectDisclosure();
  const paragraphs = (text: string): ReadonlyArray<string> => text.split("\n\n");

  expect(connection.revision).toMatch(/^whatsapp-connect-\d{4}-\d{2}-\d{2}$/u);
  expect(sha256(connection.text)).toBe(connection.contentSha256);
  expect(connection.text.length).toBeLessThanOrEqual(1024);
  expect(paragraphs(connection.text)).toEqual([
    paragraphs(signup.text)[0],
    "Para conectar este WhatsApp a tu cuenta de Fidy necesito tu autorización previa, expresa e informada para tratar tus datos personales según la política: https://app.fidyapp.com/politica",
    paragraphs(signup.text)[2],
    "Toca «Acepto» para conectarlo. Escribir un mensaje no cuenta como aceptación. No compartas contraseñas ni números de tarjeta o cuenta por WhatsApp.",
  ]);
  expect(connection.text).not.toContain("crear tu cuenta");
});
