# WhatsApp connection

A signed-in web-created User without a WhatsAppIdentity sees "Conectar WhatsApp". The application
session context reports the standing, including a connection that waits for confirmation, so a
reload returns to the masked-number question. Only one onboarding prompt shows at a time: the
provider-link prompt appears once WhatsApp is connected. "Ahora no" hides the prompt for the mounted
page and moves focus to the first visible page heading.

"Conectar WhatsApp" needs a fresh session and issues a one-time code valid for 10 minutes; a stale
session gets an "Iniciar sesión de nuevo" action. The page opens WhatsApp with the prefilled message
holding the code and polls the connection standing; "Cancelar" withdraws the code. Fidy answers that
message with the WhatsApp connection disclosure and «Acepto». A decline in WhatsApp, a WhatsApp
already connected to another account and a WhatsApp that withholds its number each end the attempt
with their own message. After «Acepto», the page asks "¿Conectar el WhatsApp terminado en NNNN?".
"Sí, conectar" attaches the WhatsAppIdentity and its ConsentRecord; "No soy yo" attaches nothing and
lets the caller start over. Pending steps keep their buttons and announce their progress. Only the
session that issued the code can confirm it. A lost confirmation response is recovered by reading the
standing.
