import type { DisclosureSnapshot } from "~/core/consent/contract";
import { accountProcessingFacts } from "./disclosure-base";

const text = `Hola, soy Fidy. Registro tus gastos desde este chat.

Para crear tu cuenta necesito tu autorización previa, expresa e informada para tratar tus datos personales según la política: https://app.fidyapp.com/politica

Usamos Kapso y Meta para atenderte por WhatsApp, y Kapso puede convertir tus notas de voz en texto con ayuda de otras empresas. Tus datos pueden tratarse fuera de Colombia. Si reenvías correos financieros, Fidy procesa su contenido para registrar movimientos y conserva el original hasta 90 días.

Toca «Acepto» para crear tu cuenta. Escribir un mensaje no cuenta como aceptación. No compartas contraseñas ni números de tarjeta o cuenta por WhatsApp.`;

export const whatsappDisclosureFacts: typeof DisclosureSnapshot.Encoded = {
  ...accountProcessingFacts,
  revision: "whatsapp-signup-2026-11-30",
  contentSha256: "e45d85b752167a9c8175263d5e6a5c2570f62aa4f6924690276a25630b33b8e9",
  text,
};
