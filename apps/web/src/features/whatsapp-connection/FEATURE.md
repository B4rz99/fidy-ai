# WhatsApp connection

A signed-in web-created User without a WhatsAppIdentity sees "Conectar WhatsApp". The application
session context reports the standing. "Ahora no" hides the prompt for the mounted page and moves
focus to the page heading.

"Conectar WhatsApp" needs a fresh session and issues a one-time code valid for 10 minutes. The page
opens WhatsApp with the prefilled message holding the code and polls the connection standing. Fidy
answers that message with the WhatsApp Consent disclosure and «Acepto». After «Acepto», the page asks
"¿Conectar el WhatsApp terminado en NNNN?". "Sí, conectar" attaches the WhatsAppIdentity and its
ConsentRecord; "No soy yo" attaches nothing and lets the caller start over. Only the session that
issued the code can confirm it. A lost confirmation response is recovered by reading the standing.
