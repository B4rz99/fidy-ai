import type { DisclosureSnapshot } from "~/core/consent/contract";

const text = `Hola, soy Fidy. Registro tus gastos desde este chat.

Para crear tu cuenta necesito tu autorización previa, expresa e informada para tratar tus datos personales según la política: https://app.fidyapp.com/politica

Usamos Kapso y Meta para atenderte por WhatsApp, y Kapso puede convertir tus notas de voz en texto con ayuda de otras empresas. Tus datos pueden tratarse fuera de Colombia. Si reenvías correos financieros, Fidy procesa su contenido para registrar movimientos y conserva el original hasta 90 días.

Toca «Acepto» para crear tu cuenta. Escribir un mensaje no cuenta como aceptación. No compartas contraseñas ni números de tarjeta o cuenta por WhatsApp.`;

export const whatsappDisclosureFacts: typeof DisclosureSnapshot.Encoded = {
  serviceMarket: "CO",
  locale: "es-CO",
  revision: "whatsapp-signup-2026-11-30",
  contentSha256: "e45d85b752167a9c8175263d5e6a5c2570f62aa4f6924690276a25630b33b8e9",
  text,
  policy: {
    publicUrl: "https://app.fidyapp.com/politica",
    revision: "policy-2026-10-09-browser-agents",
    contentSha256: "31930717d057070eff00a1ff27af5cb26dbafadaddb7bc1d0aa33db93c9385da",
  },
  purposes: [
    "Crear, autenticar, administrar y proteger la cuenta",
    "Registrar, organizar, consultar y presentar las finanzas personales",
    "Procesar correos financieros reenviados y conservar sus originales hasta 90 días",
    "Conservar indefinidamente muestras estructurales solo después de anonimización y aprobación humana",
    "Responder instrucciones y producir tableros, resúmenes e insights",
    "Entregar comunicaciones del servicio expresamente autorizadas",
    "Prevenir abuso e incidentes y cumplir obligaciones legales",
  ],
  dataCategories: [
    "Datos de identidad y contacto",
    "Mensajes, instrucciones y archivos",
    "Datos financieros suministrados por la persona usuaria",
    "Metadatos técnicos y de seguridad",
  ],
  duration:
    "Mientras la persona use Fidy o hasta que revoque su autorización, salvo los plazos legales aplicables.",
  revocationMethod: "Solicitar la revocación o supresión escribiendo a obarboza@fidyapp.com.",
};
