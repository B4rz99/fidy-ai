---
title: Conectar mi agente con MCP
description: Instala Fidy en tu agente y aprueba la conexión en una sola revisión.
---

MCP permite que tu agente descubra y use herramientas de Fidy con los permisos que tú apruebas. La conexión se autoriza con OAuth: nunca copias contraseñas, tokens ni códigos al chat.

## Elige cómo instalar

1. **Buscando Fidy en el directorio de tu agente**, la forma más simple: busca Fidy en el [directorio de Claude o de ChatGPT](/conectar/claude-y-chatgpt); si aún no aparece, agrega la URL `https://api.fidyapp.com/mcp` y sigue la revisión.
2. **Pegando la URL del servidor** en cualquier cliente con MCP remoto por HTTP y OAuth: agrega `https://api.fidyapp.com/mcp` como servidor remoto e inicia la autenticación desde el cliente.
3. **Desde una terminal**, para agentes de desarrollo: sigue las guías de [Claude Code](/conectar/claude-code) o [Codex](/conectar/codex).

## Revisa la conexión

Cuando se abra el navegador, verifica el dominio `app.fidyapp.com`. La revisión muestra en una sola pantalla el nombre declarado por el cliente, los permisos y la duración del acceso. El nombre no certifica la identidad del programa.

- La conexión propone **Consultar** y **Crear y modificar**; puedes desmarcar lo que no quieras conceder. El tablero (`dashboard`) es opcional y solo si lo usarás.
- La duración preseleccionada es 365 días, con 7, 30 y 90 días como alternativas. Al acercarse el vencimiento, Fidy te avisa para reconectar.
- **Si es tu primera vez**, la misma pantalla presenta la autorización de tratamiento de datos: acéptala y elige Google o Microsoft para crear tu cuenta en ese momento. No hay un registro aparte ni una contraseña que guardar.
- **Si ya tienes cuenta**, continúa con tu proveedor o selecciona **Conectar** si ya iniciaste sesión.

Cancelar no concede acceso ni crea la cuenta.

## Empieza a usar Fidy

De vuelta en tu agente, registra tu primer gasto en tus propias palabras: «almuerzo 25 mil». Después, el propio agente te ofrece configurar la captura automática de los correos de tus bancos y te pregunta antes de tocar cualquier configuración de tu correo: te entrega tu dirección de reenvío y el filtro exacto de Gmail, y prueba que la captura funciona. Los pasos manuales están en la [guía de Gmail](/correo/gmail).

Comprueba que la respuesta provenga de las herramientas de Fidy: pide «consulta mis transacciones en COP» y verifica el resultado. El servidor publica herramientas según los permisos efectivos; esta documentación no sustituye esa autorización.

## Continúa

- [Registrar y corregir transacciones](/transacciones/registrar-corregir).
- [Consultar mis finanzas](/consultar/finanzas).
- [Cambiar permisos o desconectar](/acceso/permisos).

La [CLI](/conectar/cli) es la alternativa para agentes que usan comandos de terminal. Las acciones sensibles que un agente no puede deshacer, como eliminaciones, requieren la confirmación nativa del cliente; la configuración genérica de MCP no implica que todos los clientes la soporten.
